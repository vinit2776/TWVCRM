import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { sendPushToUsers } from "@/lib/push";
import { withCronHealth } from "@/lib/cron-ping";
import { getApprovalThreshold } from "@/lib/procurement/approval-threshold";
import { isSpendSchemaMissing } from "@/lib/task-spend";
import { loadSpendPeople, loadSpendRows } from "@/lib/task-spend-server";
import {
  parseReminderMode,
  REMINDER_MAX_AGE_DAYS,
  reminderText,
  stuckItem,
  type StuckRequest,
} from "@/lib/task-spend-reminders";

const NOTIFY_TYPE = "task_spend_reminder";
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * GET /api/cron/task-spend-reminders
 *
 * Daily. Finds each task spend that is waiting on someone past its quiet period (approval 1 day, then
 * the admins at 2; confirm a past payment 1; rejected 1; PO to issue 1; bill to add 3 days after the
 * task is resolved; bill to approve 1; bill to pay 1 after its batch date; staff claim to repay 2) and
 * nudges the people who can move it. Each stage reminds once: dedupe is the notifications row (type
 * task_spend_reminder, entity_id = request, same title) created after the wait began. Stages older
 * than 30 days, and anything before `task_spend_reminder_effective_from`, are never chased.
 *
 * Staff only: in-app notification + push. It never messages a customer or a vendor.
 * Mode `app_settings.task_spend_reminder_mode`: off / dry_run (default, also when the row is missing:
 * reports, writes and sends nothing) / live. `?dry=1` forces a preview whatever the mode.
 */
async function handler(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const admin = createAdminClient();

  const { data: settings } = await admin
    .from("app_settings")
    .select("key, value")
    .in("key", ["task_spend_reminder_mode", "task_spend_reminder_effective_from"]);
  const setting = (k: string) => (settings ?? []).find((s) => s.key === k)?.value as string | undefined;
  const mode = parseReminderMode(setting("task_spend_reminder_mode"));
  if (mode === "off") return NextResponse.json({ mode, skipped: true });
  const dry = mode !== "live" || request.nextUrl.searchParams.get("dry") === "1";

  // No effective date means nothing is chased live, never everything.
  const effectiveFrom = setting("task_spend_reminder_effective_from");
  if (!dry && !effectiveFrom) return NextResponse.json({ mode, skipped: "no effective date" });
  const now = new Date();
  const floor = Math.max(effectiveFrom ? Date.parse(effectiveFrom) : 0, now.getTime() - REMINDER_MAX_AGE_DAYS * DAY_MS);

  const { rows, error } = await loadSpendRows(admin);
  if (isSpendSchemaMissing(error)) return NextResponse.json({ mode, skipped: "not set up" });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (rows.length === 0) return NextResponse.json({ mode, dry, considered: 0, wouldNotify: [], notified: 0 });

  const issueIds = [...new Set(rows.map((r) => r.facility_issue_id))];
  const [issues, people, threshold] = await Promise.all([
    admin.from("facility_issues").select("id, issue_number, resolved_at").in("id", issueIds),
    loadSpendPeople(admin, rows.flatMap((r) => [r.requested_by, r.spend_paid_staff_id, r.spend_verbal_approver_id].filter((v): v is string => !!v))),
    getApprovalThreshold(admin),
  ]);

  const planned = rows.flatMap((row) => {
    const issue = (issues.data ?? []).find((i) => i.id === row.facility_issue_id);
    const item = stuckItem(row as StuckRequest, {
      people,
      threshold,
      now,
      issueResolvedAt: (issue?.resolved_at as string | null) ?? null,
    });
    if (!item || !item.overdue || item.recipients.length === 0 || Date.parse(item.since) < floor) return [];
    const text = reminderText(item, {
      issueNumber: issue?.issue_number ?? "Task",
      prNumber: row.pr_number,
      amount: Number(row.spend_claim_amount ?? row.total_estimated_amount),
    });
    return [{ row, item, ...text, url: `/facility/issues/${row.facility_issue_id}?focus=spend` }];
  });

  const { data: existing } = planned.length
    ? await admin.from("notifications").select("entity_id, title, created_at").eq("type", NOTIFY_TYPE).in("entity_id", planned.map((p) => p.row.id))
    : { data: [] };
  const fresh = planned.filter(
    (p) => !(existing ?? []).some((n) => n.entity_id === p.row.id && n.title === p.title && n.created_at >= p.item.since)
  );

  if (dry) {
    return NextResponse.json({
      mode,
      dry: true,
      considered: rows.length,
      wouldNotify: fresh.map((p) => ({ title: p.title, to: p.item.recipients.map((r) => r.full_name) })),
      notified: 0,
    });
  }

  for (const p of fresh) {
    const ids = p.item.recipients.map((r) => r.id);
    await createNotificationsForUsers(ids, {
      type: NOTIFY_TYPE,
      title: p.title,
      body: p.body,
      url: p.url,
      entityType: "purchase_request",
      entityId: p.row.id,
    });
    await sendPushToUsers(ids, { title: p.title, body: p.body, url: p.url, tag: `task-spend-${p.row.id}-${p.item.stage}-${p.item.rung}` }).catch(
      (err) => console.error("[task-spend-reminders] push failed:", err instanceof Error ? err.message : "unknown")
    );
  }
  return NextResponse.json({ mode, dry: false, considered: rows.length, notified: fresh.length });
}

export const GET = withCronHealth("cron/task-spend-reminders", handler);
