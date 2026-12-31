import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { createNotification, createNotificationsForUsers } from "@/lib/in-app-notifications";
import { PC_SLIP_METHODS, amountOwed, canDecideSlip, canGiveCash, canHandleCash, slipFigures, todayIST, addDays } from "@/lib/petty-cash-slips";
import { saveVoucher, loadSlip, rpcError, slipContext, usersWithRole } from "@/lib/petty-cash-slips-server";
import { formatCurrency } from "@/lib/utils";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), note: z.string().trim().max(500).optional() }),
  z.object({ action: z.literal("reject"), note: z.string().trim().min(3, "Say why, so Accounts can tell them").max(500) }),
  z.object({ action: z.literal("hand"), voucher_no: z.string().trim().max(60).optional(), reference: z.string().trim().max(120).optional() }),
  z.object({ action: z.literal("cancel") }),
  z.object({ action: z.literal("confirm") }),
  z.object({ action: z.literal("cancel_spend"), reason: z.string().trim().min(3, "Say why this entry is wrong").max(300) }),
  z.object({ action: z.literal("cancel_given"), reason: z.string().trim().min(3, "Say what was wrong").max(300) }),
  z.object({ action: z.literal("remind") }),
  z.object({ action: z.literal("payback"), method: z.enum(PC_SLIP_METHODS), reference: z.string().trim().max(120).optional() }),
  z.object({ action: z.literal("ask_payback") }),
  z.object({ action: z.literal("approve_payback") }),
  z.object({ action: z.literal("reject_payback"), note: z.string().trim().min(3, "Say why").max(500) }),
]);

/** GET — one slip with its lines, for opening a search result. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  const slip = await loadSlip(ctx, id);
  if (!slip || (slip.person_id !== ctx.user.id && !canHandleCash(ctx.user.role))) {
    return NextResponse.json({ error: "Slip not found" }, { status: 404 });
  }
  return NextResponse.json({ data: slip, viewer: ctx.user, today: todayIST() });
}

/** PATCH /api/petty-cash/slips/[id] — approve, reject, hand over, cancel, confirm, remind, pay back. */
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

  // A claim the person opened and no longer wants: allowed while nothing has been sent.
  if (body.action === "cancel" && slip.kind === "claim") {
    if (slip.person_id !== user.id && !handler) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
    if (slip.status !== "with_person" || slip.lines.some((l) => l.status !== "draft")) {
      return NextResponse.json({ error: "Only a claim that has not been sent can be cancelled." }, { status: 409 });
    }
    await admin.from("petty_cash_slips").update({ status: "cancelled" }).eq("id", id);
    return done("cancelled");
  }

  if (body.action === "approve_payback" || body.action === "reject_payback") {
    if (user.role !== "admin") return NextResponse.json({ error: "Only an admin can approve a payment past the limit." }, { status: 403 });
    if (slip.person_id === user.id) return NextResponse.json({ error: "You cannot approve money that is for yourself." }, { status: 403 });
    const approve = body.action === "approve_payback";
    const { data } = await admin.from("petty_cash_slips")
      .update({ payback_approval: approve ? "approved" : "none", payback_note: body.action === "reject_payback" ? body.note : null })
      .eq("id", id).eq("payback_approval", "waiting").select("id");
    if (!data?.length) return NextResponse.json({ error: "Someone else just decided this. Refresh." }, { status: 409 });
    await createNotificationsForUsers(await usersWithRole(admin, ["accounts"]), {
      type: "petty_cash_slip", title: `${slip.slip_number} pay-back ${approve ? "approved" : "not approved"}`,
      body: approve ? `Pay ${formatCurrency(amountOwed(slip))} to ${slip.person_name}.` : body.action === "reject_payback" ? body.note : "",
      url: approve ? "/accounting?tab=vendor-payments" : "/petty-cash?tab=cash-desk", entityType: "pc_slip", entityId: id,
    });
    return done(approve ? "payback approved" : "payback not approved");
  }

  if (!handler) return NextResponse.json({ error: "Only Accounts or Admin can do this." }, { status: 403 });

  if (body.action === "cancel_spend") {
    const vouchers = slip.lines.map((l) => l.voucher_no).filter(Boolean).join(", ");
    const { error } = await admin.rpc("pc_cancel_box_spend", { p_slip_id: id, p_user: user.id, p_reason: body.reason });
    if (error) return rpcError(error.message);
    return done(vouchers ? `cancelled, had Tally ${vouchers}` : "cancelled");
  }

  if (body.action === "cancel_given") {
    const { error } = await admin.rpc("pc_cancel_slip", { p_slip_id: id, p_user: user.id, p_reason: body.reason });
    if (error) return rpcError(error.message);
    if (slip.person_id) {
      await tell(slip.person_id, `${slip.slip_number} cancelled`, `${formatCurrency(slip.amount)} is no longer recorded against you. ${body.reason}`, "my-cash");
    }
    return done("cancelled");
  }

  if (body.action === "payback") {
    const { data: paid, error } = await admin.rpc("pc_pay_back", { p_slip_id: id, p_user: user.id, p_method: body.method, p_reference: body.reference || null });
    if (error) return rpcError(error.message);
    if (slip.person_id) {
      await tell(slip.person_id, `${formatCurrency(Number(paid))} paid back to you`, `${slip.slip_number}: ${slip.purpose}.`, "my-cash");
    }
    return done("paid back");
  }

  if (body.action === "ask_payback") {
    const { data } = await admin.from("petty_cash_slips").update({ payback_approval: "waiting", payback_note: null })
      .eq("id", id).eq("status", "to_repay").eq("payback_approval", "none").select("id");
    if (!data?.length) return NextResponse.json({ error: "This is not waiting to be paid back." }, { status: 409 });
    await createNotificationsForUsers((await usersWithRole(admin, ["admin"])).filter((a) => a !== user.id), {
      type: "petty_cash_slip_approval", title: `Pay-back past the monthly limit: ${formatCurrency(amountOwed(slip))}`,
      body: `${slip.person_name} paid this from their own money (${slip.purpose}).`, url: "/approvals",
      entityType: "pc_slip", entityId: id,
    });
    return done("sent to admin");
  }

  if (body.action === "hand") {
    if (!canGiveCash(user.role)) return NextResponse.json({ error: "Only Accounts can hand over cash. They hold it." }, { status: 403 });
    if (slip.kind === "box" && !body.voucher_no) return NextResponse.json({ error: "Enter the Tally voucher number." }, { status: 400 });
    const due = addDays(todayIST(), ctx.settings.dueDays);
    const { error } = await admin.rpc("pc_hand_slip", { p_slip_id: id, p_user: user.id, p_reference: body.reference || null, p_due_date: due });
    if (error) return rpcError(error.message);
    if (slip.person_id) {
      await tell(slip.person_id, `You were given ${formatCurrency(slip.amount)} petty cash`,
        `${slip.purpose}. Confirm you received it and send your bills.`, "my-cash");
    }
    if (slip.kind === "box" && body.voucher_no) await saveVoucher(ctx, slip.lines.map((l) => l.id), body.voucher_no);
    return done(slip.kind === "box" ? "paid" : "with_person");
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
