import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { requireRole } from "@/lib/vo-reminders-route";
import { loadVoReminderContext } from "@/lib/vo-reminder-send";

const Body = z.object({ partyKey: z.string().min(1), note: z.string().trim().min(5).max(500) });

/**
 * POST /api/vo-reminders/approve-backlog — admin signs off one party's older
 * (pre go-live) invoices so reminders may start. Per party, with a note, never
 * "approve all". Sends nothing itself.
 */
export async function POST(req: Request) {
  const auth = await requireRole(["admin"]);
  if (auth instanceof NextResponse) return auth;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "partyKey and a note of at least 5 characters are required" }, { status: 400 });

  const admin = createAdminClient();
  const ctx = await loadVoReminderContext(admin, new Date());
  if (!ctx.goLiveAt) return NextResponse.json({ error: "Set the reminder go-live date first: until then every invoice counts as older" }, { status: 409 });

  const ids = ctx.rows
    .filter((r) => r.party.key === parsed.data.partyKey && r.delivered && !r.on_hold && r.balance_due > 0
      && !r.backlog_exempt && r.created_at < (ctx.goLiveAt as string) && !r.reminder_enrolled_at)
    .map((r) => r.id);
  if (ids.length === 0) return NextResponse.json({ error: "No unsigned older invoices for this party" }, { status: 404 });

  const at = new Date().toISOString();
  const { error } = await admin.from("billing_statements").update({ reminder_enrolled_at: at, reminder_enrolled_by: auth.id }).in("id", ids);
  if (error) {
    const missing = error.code === "42703" || error.code === "PGRST204";
    return NextResponse.json({ error: missing ? "The reminder sign-off migration has not been applied yet" : "Could not record the sign-off" }, { status: missing ? 503 : 500 });
  }
  for (const id of ids) {
    void logAudit(admin, {
      entityType: "billing_statement", entityId: id, action: "update", performedBy: auth.id,
      changes: { reminder_enrolled_at: { old: null, new: at }, reminder_signoff_note: { old: null, new: parsed.data.note } },
    });
  }
  return NextResponse.json({ signedOff: ids.length });
}
