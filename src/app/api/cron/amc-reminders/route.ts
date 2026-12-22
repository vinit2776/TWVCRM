import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { sendPushToUsers } from "@/lib/push";
import { withCronHealth } from "@/lib/cron-ping";
import { parseReminderMode } from "@/lib/task-spend-reminders";
import { AMC_REMINDER_MAX_AGE_DAYS, planReminders, type ReminderPo } from "@/lib/procurement/amc-reminders";

const NOTIFY_TYPE = "amc_reminder";
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * GET /api/cron/amc-reminders
 *
 * Daily. Chases AMC work that is waiting: a visit report due soon or overdue, a filed report with
 * no invoice after three days, and a vendor's QR upload nobody has checked after a day. Staff only
 * (office admin, falling back to manager and admin): in-app notification plus push. It never
 * messages a vendor or a customer. Each rung is sent once per cycle; the dedupe is the
 * notifications row (type amc_reminder, same entity and title, newer than the rung's start).
 *
 * Mode `app_settings.amc_reminder_mode`: off / dry_run (default, also when the row is missing:
 * reports, writes and sends nothing) / live. Live also needs `amc_reminder_effective_from`; nothing
 * older is chased. `?dry=1` forces a preview whatever the mode.
 */
async function handler(request: NextRequest) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const admin = createAdminClient();

  const { data: settings } = await admin
    .from("app_settings")
    .select("key, value")
    .in("key", ["amc_reminder_mode", "amc_reminder_effective_from"]);
  const setting = (k: string) => (settings ?? []).find((s) => s.key === k)?.value as string | undefined;
  const mode = parseReminderMode(setting("amc_reminder_mode"));
  if (mode === "off") return NextResponse.json({ mode, skipped: true });
  const dry = mode !== "live" || request.nextUrl.searchParams.get("dry") === "1";

  const effectiveFrom = setting("amc_reminder_effective_from");
  if (!dry && !effectiveFrom) return NextResponse.json({ mode, skipped: "no effective date" });
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
  const floor = Math.max(effectiveFrom ? Date.parse(effectiveFrom) : 0, now.getTime() - AMC_REMINDER_MAX_AGE_DAYS * DAY_MS);

  const { data: poRows, error } = await admin
    .from("purchase_orders")
    .select(`
      id, po_number, po_type, status, amc_terminated_at, billing_cycle, cycle_count, opening_cycles, unit_cost_per_cycle, cycle_split_after, previous_billing_cycle, previous_unit_cost_per_cycle,
      amc_start_date, amc_end_date, service_start_date, amc_visits_covered,
      purchase_requests(expenditure_type),
      po_service_reports(id, created_at),
      vendor_bills(approval_status, payment_status, service_report_id)
    `)
    .eq("po_type", "service")
    .eq("status", "ordered")
    .is("amc_terminated_at", null);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  type PoRow = ReminderPo & {
    purchase_requests: { expenditure_type: string | null } | Array<{ expenditure_type: string | null }> | null;
    po_service_reports: Array<{ id: string; created_at: string }> | null;
    vendor_bills: Array<{ approval_status: string | null; payment_status: string | null; service_report_id: string | null }> | null;
  };
  const isAmc = (r: PoRow) => {
    const pr = Array.isArray(r.purchase_requests) ? r.purchase_requests[0] : r.purchase_requests;
    return pr?.expenditure_type === "amc" && !!r.amc_start_date;
  };
  const pos = ((poRows ?? []) as unknown as PoRow[]).filter(isAmc).map((r) => ({
    po: r,
    reports: r.po_service_reports ?? [],
    bills: r.vendor_bills ?? [],
  }));

  // The review column arrives with a migration; until then there are no uploads to chase.
  const { data: uploadRows, error: uploadError } = await admin
    .from("amc_event_attachments")
    .select("id, created_at, asset:facility_assets!amc_event_attachments_asset_id_fkey(name, asset_code)")
    .eq("uploaded_by_vendor", true)
    .eq("review_status", "pending");
  const uploads = uploadError
    ? []
    : ((uploadRows ?? []) as unknown as Array<{ id: string; created_at: string; asset: { name: string; asset_code: string } | null }>).map((u) => ({
        id: u.id,
        created_at: u.created_at,
        asset_label: u.asset ? `${u.asset.asset_code} ${u.asset.name}` : "An asset",
      }));

  const planned = planReminders(pos, uploads, today, now).filter((p) => Date.parse(p.since) >= floor);
  const { data: existing } = planned.length
    ? await admin.from("notifications").select("entity_id, title, created_at").eq("type", NOTIFY_TYPE).in("entity_id", planned.map((p) => p.entityId))
    : { data: [] };
  const fresh = planned.filter((p) => !(existing ?? []).some((n) => n.entity_id === p.entityId && n.title === p.title && n.created_at >= p.since));

  const find = async (roles: string[]) => {
    const { data } = await admin.from("users").select("id").in("role", roles).eq("is_active", true);
    return ((data ?? []) as { id: string }[]).map((u) => u.id);
  };
  let recipients = await find(["office_admin"]);
  if (recipients.length === 0) recipients = await find(["manager", "admin"]);

  if (dry) {
    return NextResponse.json({
      mode,
      dry: true,
      considered: pos.length,
      uploads: uploads.length,
      wouldNotify: fresh.map((p) => ({ title: p.title, body: p.body })),
      recipients: recipients.length,
      notified: 0,
    });
  }

  for (const p of fresh) {
    await createNotificationsForUsers(recipients, {
      type: NOTIFY_TYPE,
      title: p.title,
      body: p.body,
      url: p.url,
      entityType: p.entityType,
      entityId: p.entityId,
    });
    await sendPushToUsers(recipients, { title: p.title, body: p.body, url: p.url, tag: `amc-${p.entityId}-${p.title}` }).catch(
      (err) => console.error("[amc-reminders] push failed:", err instanceof Error ? err.message : "unknown")
    );
  }
  return NextResponse.json({ mode, dry: false, considered: pos.length, notified: fresh.length });
}

export const GET = withCronHealth("cron/amc-reminders", handler);
