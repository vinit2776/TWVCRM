import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { resend, EMAIL_FROM, EMAIL_REPLY_TO } from "@/lib/mailer";
import { pingCronHealth } from "@/lib/cron-ping";
import {
  SILENT_AFTER_DAYS,
  buildRecipients,
  findSilentCentres,
  parseReminderMode,
  type Assignment,
  type CentreLastLog,
  type Recipient,
} from "@/lib/consumption-reminder";

export const maxDuration = 60;

/**
 * GET /api/cron/consumption-reminder
 *
 * Mondays 09:30 IST. Emails each person assigned to a centre (user_locations) that has logged no
 * consumption for 14 days, listing those centres with a link to the logging page. Staff only: it
 * never contacts a customer, and sends nothing when every centre has logged.
 *
 * Why: item history on vendor bills reads consumption logs, so a silent centre shows
 * "No usage logged" on everything bought for it.
 *
 * Mode `app_settings.consumption_reminder_mode`: off / dry_run (default, also when unset: reports
 * who would get what, sends nothing) / live. `?dry=1` forces a preview.
 */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

function renderEmail(r: Recipient, baseUrl: string): { subject: string; html: string } {
  const n = r.centres.length;
  const rows = r.centres
    .map(
      (c) => `<tr>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;">${esc(c.name)}</td>
        <td style="padding:6px 8px;border-bottom:1px solid #e5e7eb;text-align:right;">${
          c.daysSince === null ? "never logged" : `${c.daysSince} days ago`
        }</td></tr>`,
    )
    .join("");
  const subject = `Consumption not logged at ${n} centre${n === 1 ? "" : "s"}`;
  const html = `<div style="font-family:-apple-system,BlinkMacSystemFont,Helvetica,Arial,sans-serif;max-width:600px;margin:0 auto;color:#111827;">
    <h2 style="margin:0 0 8px 0;">Please log consumption</h2>
    <p style="color:#374151;">Hi ${esc(r.fullName?.trim() || "there")}, ${n === 1 ? "this centre has" : "these centres have"} logged no consumption in the last ${SILENT_AFTER_DAYS} days:</p>
    <table style="width:100%;border-collapse:collapse;font-size:14px;">
      <thead><tr style="background:#f9fafb;"><th style="padding:8px;text-align:left;border-bottom:2px solid #d1d5db;">Centre</th><th style="padding:8px;text-align:right;border-bottom:2px solid #d1d5db;">Last logged</th></tr></thead>
      <tbody>${rows}</tbody></table>
    <p style="color:#374151;">Logging what was used each week lets us see usage next to purchases when bills are reviewed.</p>
    <p style="text-align:center;margin:20px 0;"><a href="${baseUrl}/procurement/consumption" style="background:#1f2937;color:#fff;padding:10px 20px;text-decoration:none;border-radius:6px;font-weight:600;">Log consumption →</a></p>
  </div>`;
  return { subject, html };
}

async function handler(request: NextRequest, report: (d: Record<string, unknown>) => void) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const admin = createAdminClient();

  const { data: setting } = await admin.from("app_settings").select("value").eq("key", "consumption_reminder_mode").maybeSingle();
  const mode = parseReminderMode(setting?.value as string | undefined);
  if (mode === "off") {
    report({ mode, skipped: true });
    return NextResponse.json({ mode, skipped: true });
  }
  const dry = mode !== "live" || request.nextUrl.searchParams.get("dry") === "1";

  const { data: locs, error: locErr } = await admin.from("locations").select("id, name").eq("is_active", true);
  if (locErr) throw new Error(locErr.message);

  // Latest active log per centre (voided logs do not count).
  const centres: CentreLastLog[] = [];
  for (const l of locs ?? []) {
    const { data: last, error } = await admin
      .from("consumption_logs")
      .select("logged_at")
      .eq("location_id", l.id)
      .eq("status", "active")
      .order("logged_at", { ascending: false })
      .limit(1);
    if (error) throw new Error(error.message);
    centres.push({ locationId: l.id, name: (l.name as string).trim(), lastLoggedAt: (last?.[0]?.logged_at as string | undefined) ?? null });
  }
  const silent = findSilentCentres(centres, new Date());

  const { data: ul, error: ulErr } = await admin
    .from("user_locations")
    .select("user_id, location_id, user:users!inner(email, full_name, is_active)")
    .eq("user.is_active", true);
  if (ulErr) throw new Error(ulErr.message);
  type Row = { user_id: string; location_id: string; user: { email: string | null; full_name: string | null } | { email: string | null; full_name: string | null }[] };
  const assignments: Assignment[] = ((ul ?? []) as unknown as Row[]).map((r) => {
    const u = Array.isArray(r.user) ? r.user[0] : r.user;
    return { userId: r.user_id, email: u?.email ?? null, fullName: u?.full_name ?? null, locationId: r.location_id };
  });
  const recipients = buildRecipients(assignments, silent);

  const summary = {
    mode,
    silentCentres: silent.map((c) => ({ name: c.name, daysSince: c.daysSince })),
    recipients: recipients.map((r) => ({ name: r.fullName, email: r.email, centres: r.centres.length })),
  };
  // Names and counts only, no email addresses: the health record is not the place for contact details.
  const health = {
    mode,
    silent_centres: silent.map((c) => ({ name: c.name, days_since: c.daysSince })),
    recipients: recipients.map((r) => ({ name: r.fullName, centres: r.centres.length })),
  };
  if (dry || recipients.length === 0) {
    report({ ...health, dry, sent: 0 });
    return NextResponse.json({ ...summary, dry, sent: 0 });
  }

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "https://twv-crm.vercel.app";
  let sent = 0;
  const failed: string[] = [];
  for (const r of recipients) {
    const { subject, html } = renderEmail(r, baseUrl);
    const res = await resend.emails.send({ from: EMAIL_FROM, replyTo: EMAIL_REPLY_TO, to: r.email, subject, html });
    if (res.error) failed.push(r.userId);
    else sent += 1;
  }
  report({ ...health, dry: false, sent, failed: failed.length });
  return NextResponse.json({ ...summary, dry: false, sent, failed: failed.length });
}

/**
 * Same health bookkeeping as withCronHealth (a 401 probe records nothing; a throw records an error),
 * but the record carries what the run decided, so a dry-run can be reviewed without calling the route.
 */
export async function GET(request: NextRequest) {
  const job = "cron/consumption-reminder";
  let details: Record<string, unknown> = {};
  try {
    const res = await handler(request, (d) => {
      details = d;
    });
    if (res.status !== 401) await pingCronHealth(job, res.ok ? "ok" : "error", { http_status: res.status, ...details });
    return res;
  } catch (err) {
    await pingCronHealth(job, "error", { error: String(err).slice(0, 300) });
    throw err;
  }
}
