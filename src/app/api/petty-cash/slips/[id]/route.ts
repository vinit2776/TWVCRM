import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { createNotification } from "@/lib/in-app-notifications";
import { canDecideSlip, canHandleCash, slipFigures, todayIST, addDays } from "@/lib/petty-cash-slips";
import { loadSlip, rpcError, slipContext } from "@/lib/petty-cash-slips-server";
import { formatCurrency } from "@/lib/utils";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), note: z.string().trim().max(500).optional() }),
  z.object({ action: z.literal("reject"), note: z.string().trim().min(3, "Say why, so Accounts can tell them").max(500) }),
  z.object({ action: z.literal("hand"), reference: z.string().trim().max(120).optional() }),
  z.object({ action: z.literal("cancel") }),
  z.object({ action: z.literal("confirm") }),
  z.object({ action: z.literal("remind") }),
]);

/** PATCH /api/petty-cash/slips/[id] — approve, reject, hand over, cancel, confirm receipt, remind. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const slip = await loadSlip(ctx, id);
  if (!slip) return NextResponse.json({ error: "Slip not found" }, { status: 404 });

  const { user, admin } = ctx;
  const body = parsed.data;
  const handler = canHandleCash(user.role);
  const done = (to: string) => {
    logAudit(ctx.supabase, { entityType: "pc_slip", entityId: id, action: "update", performedBy: user.id,
      changes: { [body.action]: { old: slip.status, new: to } } });
    return NextResponse.json({ success: true });
  };
  const tell = (userId: string, title: string, text: string, tab: string) =>
    createNotification({ userId, type: "petty_cash_slip", title, body: text, url: `/petty-cash?tab=${tab}`, entityType: "pc_slip", entityId: id });

  if (body.action === "approve" || body.action === "reject") {
    const decision = canDecideSlip(user.role, user.id, slip);
    if (!decision.ok) return NextResponse.json({ error: decision.reason }, { status: 403 });
    const approve = body.action === "approve";
    const { error } = await admin.rpc("pc_decide_slip", { p_slip_id: id, p_admin_id: user.id, p_approve: approve, p_note: body.note || null });
    if (error) return rpcError(error.message);
    await tell(slip.created_by, `${slip.slip_number} ${approve ? "approved" : "rejected"}`,
      approve ? `Hand ${formatCurrency(slip.amount)} to ${slip.person_name} and record it.` : `${body.note}`, "cash-desk");
    return done(approve ? "ready" : "rejected");
  }

  if (body.action === "confirm") {
    if (slip.person_id !== user.id) return NextResponse.json({ error: "Only the person who received the money can confirm it." }, { status: 403 });
    await admin.from("petty_cash_slips").update({ confirmed_at: new Date().toISOString() }).eq("id", id).is("confirmed_at", null);
    return done("confirmed");
  }

  if (!handler) return NextResponse.json({ error: "Only Accounts or Admin can do this." }, { status: 403 });

  if (body.action === "hand") {
    const due = addDays(todayIST(), ctx.settings.dueDays);
    const { error } = await admin.rpc("pc_hand_slip", { p_slip_id: id, p_user: user.id, p_reference: body.reference || null, p_due_date: due });
    if (error) return rpcError(error.message);
    if (slip.person_id) {
      await tell(slip.person_id, `You were given ${formatCurrency(slip.amount)} petty cash`,
        `${slip.purpose}. Confirm you received it and send your bills.`, "my-cash");
    }
    return done("with_person");
  }

  if (body.action === "cancel") {
    const { data } = await admin.from("petty_cash_slips").update({ status: "cancelled" })
      .eq("id", id).in("status", ["waiting_admin", "ready"]).select("id");
    if (!data?.length) return NextResponse.json({ error: "Only a slip whose money has not been given can be cancelled." }, { status: 409 });
    return done("cancelled");
  }

  // remind
  const toSend = slipFigures(slip, todayIST()).toSend;
  if (toSend <= 0) return NextResponse.json({ error: "Nothing is waiting on this person, so there is nothing to remind them about." }, { status: 400 });
  await admin.from("petty_cash_slips").update({ reminded_at: new Date().toISOString(), reminder_count: slip.reminder_count + 1 }).eq("id", id);
  if (slip.person_id) {
    await tell(slip.person_id, `Please send bills for ${formatCurrency(toSend)}`, `${slip.slip_number}: ${slip.purpose}.`, "my-cash");
  }
  return done("reminded");
}
