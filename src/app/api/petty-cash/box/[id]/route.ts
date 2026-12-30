import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { createNotification } from "@/lib/in-app-notifications";
import { PC_BOX_METHODS, canDecideCash } from "@/lib/petty-cash-box";
import { canHandleCash } from "@/lib/petty-cash-slips";
import { rpcError, slipContext } from "@/lib/petty-cash-slips-server";
import { formatCurrency } from "@/lib/utils";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("reject"), note: z.string().trim().min(3, "Say why, so Accounts knows").max(500) }),
  z.object({ action: z.literal("cancel") }),
  z.object({ action: z.literal("pay"), method: z.enum(PC_BOX_METHODS), reference: z.string().trim().min(3, "Enter the payment reference").max(120) }),
]);

/** PATCH /api/petty-cash/box/[id] — approve, reject (admin), cancel, pay (Accounts or Admin). */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  const { user, admin } = ctx;
  if (!canHandleCash(user.role)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const body = parsed.data;

  const { data: row } = await admin.from("petty_cash_box_requests")
    .select("id, request_number, amount, status, requested_by").eq("id", id).maybeSingle();
  if (!row) return NextResponse.json({ error: "Request not found" }, { status: 404 });
  const changed = () => NextResponse.json({ error: "Someone else just changed this request. Refresh." }, { status: 409 });
  const tell = (title: string, text: string, url: string) =>
    createNotification({ userId: row.requested_by, type: "petty_cash_box", title, body: text, url, entityType: "pc_box_request", entityId: id });
  const done = (to: string) => {
    logAudit(ctx.supabase, { entityType: "pc_box_request", entityId: id, action: "update", performedBy: user.id,
      changes: { [body.action]: { old: row.status, new: to } } });
    return NextResponse.json({ success: true });
  };

  if (body.action === "approve" || body.action === "reject") {
    if (!canDecideCash(user.role)) return NextResponse.json({ error: "Only an admin can decide this." }, { status: 403 });
    const approve = body.action === "approve";
    const { data } = await admin.from("petty_cash_box_requests")
      .update({ status: approve ? "approved" : "rejected", decided_by: user.id, decided_at: new Date().toISOString(),
        decision_note: body.action === "reject" ? body.note : null })
      .eq("id", id).eq("status", "waiting").select("id");
    if (!data?.length) return changed();
    await tell(`${row.request_number} ${approve ? "approved" : "rejected"}`,
      body.action === "reject" ? body.note : `Pay ${formatCurrency(Number(row.amount))} from Acc Payables.`,
      approve ? "/accounting?tab=vendor-payments" : "/petty-cash?tab=cash-desk");
    return done(approve ? "approved" : "rejected");
  }

  if (body.action === "cancel") {
    const { data } = await admin.from("petty_cash_box_requests").update({ status: "cancelled" })
      .eq("id", id).in("status", ["waiting", "approved"]).select("id");
    if (!data?.length) return changed();
    return done("cancelled");
  }

  const { error } = await admin.rpc("pc_box_pay", { p_request_id: id, p_user: user.id, p_method: body.method, p_reference: body.reference });
  if (error) return rpcError(error.message);
  return done("paid");
}
