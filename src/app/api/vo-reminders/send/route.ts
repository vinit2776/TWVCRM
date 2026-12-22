import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { isProductionDatabase } from "@/lib/environment";
import { fetchCcPools } from "@/lib/payment-reminder";
import { requireRole, SEND_ROLES } from "@/lib/vo-reminders-route";
import { loadVoReminderContext, manualPlanFor, sendParty } from "@/lib/vo-reminder-send";

const Body = z.object({ partyKey: z.string().min(1), invoiceCount: z.number().int().positive(), totalBalance: z.number().nonnegative() });

/**
 * POST /api/vo-reminders/send — a person sends one party's combined reminder.
 * Ignores the day ladder and the cron mode, never a held party. The body
 * repeats what the confirm dialog showed (invoice count and total); if the
 * party changed since, nothing is sent.
 */
export async function POST(req: Request) {
  const auth = await requireRole(SEND_ROLES);
  if (auth instanceof NextResponse) return auth;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "partyKey, invoiceCount and totalBalance are required" }, { status: 400 });

  const admin = createAdminClient();
  const now = new Date();
  const ctx = await loadVoReminderContext(admin, now);
  const m = manualPlanFor(ctx, parsed.data.partyKey);
  if ("error" in m) return NextResponse.json({ error: m.error }, { status: m.status });
  if (m.plan.rows.length !== parsed.data.invoiceCount || Math.abs(m.plan.totalBalance - parsed.data.totalBalance) > 0.5) {
    return NextResponse.json({ error: "This party's invoices changed since you opened it. Reload and check again." }, { status: 409 });
  }

  const r = await sendParty(admin, m.plan, {
    today: ctx.today, now, pools: await fetchCcPools(admin), isProduction: isProductionDatabase(),
    sink: process.env.VO_REMINDER_TEST_SINK, contact: ctx.contact.get(m.plan.partyKey) ?? null,
    state: ctx.state, trigger: { by: "manual", userId: auth.id },
  });
  void logAudit(admin, {
    entityType: "billing_statement", entityId: m.plan.rows[0].id, action: "email_sent", performedBy: auth.id,
    changes: { vo_reminder: { old: null, new: { party: m.plan.partyKey, invoices: m.plan.rows.length, result: r.result } } },
  });
  const status = r.result === "sent" ? 200 : r.result === "blocked" ? 409 : r.result === "skipped" ? 422 : 502;
  return NextResponse.json({ ...r, invoices: m.plan.rows.length }, { status });
}
