import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { canEditLines, needsReceiptConfirm } from "@/lib/petty-cash-slips";
import { loadSlip, slipContext, usersWithRole } from "@/lib/petty-cash-slips-server";
import { formatCurrency } from "@/lib/utils";

// line_id sends just that line, as happens when an expense is added; without it every unsent line goes.
const bodySchema = z.object({ received: z.boolean().optional(), line_id: z.string().uuid().optional() });

/**
 * POST — send unsent lines on this slip to Accounts. Part of the money can be sent first.
 * The person holding the money must confirm they got it ({ received: true }) the first time.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  const slip = await loadSlip(ctx, id);
  if (!slip) return NextResponse.json({ error: "Slip not found" }, { status: 404 });
  const allowed = canEditLines(ctx.user.role, ctx.user.id, slip);
  if (!allowed.ok) return NextResponse.json({ error: allowed.reason }, { status: 403 });

  const body = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!body.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const confirming = needsReceiptConfirm(slip, ctx.user.id);
  if (confirming && !body.data.received) {
    return NextResponse.json({ error: `Confirm you received ${formatCurrency(slip.amount)} before submitting.` }, { status: 409 });
  }
  const only = body.data.line_id;
  if (!slip.lines.some((l) => l.status === "draft" && (!only || l.id === only))) {
    return NextResponse.json({ error: "Add at least one line before sending." }, { status: 400 });
  }
  if (confirming) {
    const { error: confirmError } = await ctx.admin.from("petty_cash_slips")
      .update({ confirmed_at: new Date().toISOString() }).eq("id", id).is("confirmed_at", null);
    if (confirmError) return NextResponse.json({ error: confirmError.message }, { status: 500 });
  }

  let update = ctx.admin.from("petty_cash_slip_lines")
    .update({ status: "sent", sent_at: new Date().toISOString() })
    .eq("slip_id", id).eq("status", "draft");
  if (only) update = update.eq("id", only);
  const { data: sent, error } = await update.select("id, amount");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!sent?.length) return NextResponse.json({ error: "Add at least one line before sending." }, { status: 400 });

  const { error: slipError } = await ctx.admin.from("petty_cash_slips").update({ status: "sent" }).eq("id", id);
  if (slipError) return NextResponse.json({ error: slipError.message }, { status: 500 });

  const total = sent.reduce((t, l) => t + Number(l.amount), 0);
  logAudit(ctx.supabase, { entityType: "pc_slip", entityId: id, action: "update", performedBy: ctx.user.id,
    changes: { lines_sent: { old: null, new: total }, ...(confirming ? { receipt_confirmed: { old: null, new: slip.amount } } : {}) } });
  await createNotificationsForUsers((await usersWithRole(ctx.admin, ["accounts"])).filter((u) => u !== ctx.user.id), {
    type: "petty_cash_slip_sent", title: `${slip.person_name} sent ${formatCurrency(total)} of petty cash bills`,
    body: `${slip.slip_number}: ${slip.purpose}.`, url: "/petty-cash?tab=cash-desk", entityType: "pc_slip", entityId: id,
  });
  const large = slip.lines.filter((l) => l.needs_approval && sent.some((s) => s.id === l.id));
  if (large.length) {
    const approvers = (await usersWithRole(ctx.admin, ["admin", "manager"])).filter((u) => u !== ctx.user.id && u !== slip.person_id);
    await createNotificationsForUsers(approvers, {
      type: "petty_cash_slip_sent", title: `Approve ${slip.person_name}'s spend of ${formatCurrency(large.reduce((t, l) => t + l.amount, 0))}`,
      body: large.map((l) => l.description).join(", "), url: "/petty-cash", entityType: "pc_slip", entityId: id,
    });
  }
  return NextResponse.json({ success: true });
}
