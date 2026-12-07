import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { requireRole, VIEW_ROLES } from "@/lib/vo-reminders-route";
import { loadVoReminderContext, manualPlanFor } from "@/lib/vo-reminder-send";
import { buildVoReminderEmail } from "@/lib/vo-reminder-email";

/**
 * GET /api/vo-reminders/preview — every billed party with what would be sent
 * and why a party is held. Read-only: sends and writes nothing.
 */
export async function GET() {
  const auth = await requireRole(VIEW_ROLES);
  if (auth instanceof NextResponse) return auth;
  const admin = createAdminClient();
  const ctx = await loadVoReminderContext(admin, new Date());
  const emailOf = new Map(ctx.rows.map((r) => [r.id, ctx.state.get(r.id)?.razorpay_payment_link_url ?? null]));

  const parties = ctx.plans.map((p) => {
    const rows = p.rows.map((r) => {
      const backlog = !!ctx.goLiveAt && !r.backlog_exempt && r.created_at < ctx.goLiveAt;
      return {
        id: r.id, statement_number: r.statement_number, case_number: r.case_number, client_name: r.client_name,
        due_date: r.due_date, balance_due: r.balance_due, backlog, signed_off: !!r.reminder_enrolled_at,
      };
    });
    // The email a manual send would produce (held parties have none).
    const manual = manualPlanFor(ctx, p.partyKey);
    const email = "plan" in manual
      ? buildVoReminderEmail(manual.plan, manual.plan.rows.map((r) => ({ ...r, pay_url: emailOf.get(r.id) ?? null })), ctx.today)
      : null;
    return {
      partyKey: p.partyKey, partyName: p.partyName, decision: p.decision, reason: p.reason,
      totalBalance: p.totalBalance, overdueBalance: p.overdueBalance, undelivered: p.undelivered,
      email_to: ctx.contact.get(p.partyKey)?.email ?? null,
      unsignedBacklog: rows.filter((r) => r.backlog && !r.signed_off).length,
      canSend: "plan" in manual && !!ctx.contact.get(p.partyKey)?.email,
      rows,
      email: email ? { subject: email.subject, html: email.html } : null,
    };
  });
  return NextResponse.json({ mode: ctx.mode, goLiveAt: ctx.goLiveAt, today: ctx.today, parties });
}
