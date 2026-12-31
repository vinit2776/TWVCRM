import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { canGiveCash, canHandleCash } from "@/lib/petty-cash-slips";
import { rpcError, slipContext, usersWithRole } from "@/lib/petty-cash-slips-server";
import { formatCurrency } from "@/lib/utils";

const COLUMNS = "id, amount, collected_by, collected_at, created_at, handover_requested_at, collector:users!booking_payments_collected_by_fkey(full_name), booking:bookings!booking_payments_booking_id_fkey(id, booking_number, guest_name, guest_company)";

/** GET — booking cash not yet with Accounts: your own, or everyone's for Accounts (?scope=all). */
export async function GET(request: NextRequest) {
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  const all = request.nextUrl.searchParams.get("scope") === "all" && canHandleCash(ctx.user.role);
  let query = ctx.admin.from("booking_payments").select(COLUMNS)
    .eq("payment_mode", "cash").eq("status", "verified").eq("cash_handover_status", "pending_handover")
    .order("created_at", { ascending: false }).limit(200);
  if (!all) query = query.eq("collected_by", ctx.user.id);
  const [{ data, error }, { data: opening }] = await Promise.all([
    query,
    ctx.admin.from("petty_cash_box_ledger").select("created_at").eq("kind", "opening").order("created_at").limit(1).maybeSingle(),
  ]);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ items: data ?? [], box_opened_at: opening?.created_at ?? null, viewer: { id: ctx.user.id, role: ctx.user.role } });
}

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("hand"), ids: z.array(z.string().uuid()).min(1, "Tick at least one booking.").max(200) }),
  z.object({ action: z.literal("confirm"), id: z.string().uuid() }),
  z.object({ action: z.literal("deposit"), amount: z.number().positive("Enter the amount").max(10_000_000), reference: z.string().trim().min(3, "Enter the bank reference").max(120) }),
]);

/** POST — hand booking cash over, confirm it arrived, or deposit box cash in the bank. */
export async function POST(request: NextRequest) {
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const body = parsed.data;
  if (body.action !== "hand" && !canHandleCash(ctx.user.role)) {
    return NextResponse.json({ error: "Only Accounts or Admin can do this." }, { status: 403 });
  }

  if (body.action === "deposit" && !canGiveCash(ctx.user.role)) {
    return NextResponse.json({ error: "Only Accounts can deposit box cash. They hold it." }, { status: 403 });
  }

  if (body.action === "hand") {
    const { error } = await ctx.admin.rpc("pc_handover_request", { p_ids: body.ids, p_user: ctx.user.id });
    if (error) return rpcError(error.message);
    const { data } = await ctx.admin.from("booking_payments").select("amount").in("id", body.ids);
    const total = (data ?? []).reduce((t, r) => t + Number(r.amount), 0);
    for (const id of body.ids) {
      logAudit(ctx.supabase, { entityType: "booking_payment", entityId: id, action: "update", performedBy: ctx.user.id,
        changes: { handover: { old: null, new: "requested" } } });
    }
    await createNotificationsForUsers((await usersWithRole(ctx.admin, ["accounts"])).filter((u) => u !== ctx.user.id), {
      type: "petty_cash_slip_sent", title: `${ctx.user.full_name} is handing over ${formatCurrency(total)} of booking cash`,
      body: "Count it, then confirm you received it on the Cash desk.", url: "/petty-cash?tab=cash-desk",
    });
    return NextResponse.json({ success: true });
  }

  if (body.action === "confirm") {
    const { data: inBox, error } = await ctx.admin.rpc("pc_handover_confirm", { p_payment_id: body.id, p_user: ctx.user.id, p_notes: null });
    if (error) return rpcError(error.message);
    logAudit(ctx.supabase, { entityType: "booking_payment", entityId: body.id, action: "update", performedBy: ctx.user.id,
      changes: { cash_handover_status: { old: "pending_handover", new: "handed_over" } } });
    return NextResponse.json({ in_box: inBox });
  }

  const { data: balance, error } = await ctx.admin.rpc("pc_bank_deposit", { p_amount: body.amount, p_reference: body.reference, p_user: ctx.user.id });
  if (error) return rpcError(error.message);
  logAudit(ctx.supabase, { entityType: "pc_box_request", entityId: ctx.user.id, action: "update", performedBy: ctx.user.id,
    changes: { bank_deposit: { old: null, new: `${body.amount} ref ${body.reference}` } } });
  return NextResponse.json({ balance });
}
