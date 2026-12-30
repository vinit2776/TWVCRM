import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { PC_LINE_KINDS, canEditLines, needsReceiptConfirm, returnLimit } from "@/lib/petty-cash-slips";
import { loadSlip, slipContext } from "@/lib/petty-cash-slips-server";
import { formatCurrency } from "@/lib/utils";
import { pettySpendBlockReason } from "@/lib/task-spend-server";
import { spendContext } from "@/lib/task-spend-access";

const schema = z.object({
  kind: z.enum(PC_LINE_KINDS),
  amount: z.number().positive("Enter the amount").max(10_000_000),
  description: z.string().trim().max(300).optional(),
  no_bill_reason: z.string().trim().max(300).optional(),
  return_via: z.enum(["cash", "transfer"]).optional(),
  reference: z.string().trim().max(120).optional(),
  // Set from a ticket: this bill is what paid that approved spend.
  task_spend_pr_id: z.string().uuid().optional(),
  // The holder confirming they got the money, the first time they log anything.
  received: z.boolean().optional(),
});

/**
 * POST /api/petty-cash/slips/[id]/lines — add one spend (or money returned) as a draft.
 * The person holding the money must confirm they got it ({ received: true }) the first time.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const f = parsed.data;

  const slip = await loadSlip(ctx, id);
  if (!slip) return NextResponse.json({ error: "Slip not found" }, { status: 404 });
  const allowed = canEditLines(ctx.user.role, ctx.user.id, slip);
  if (!allowed.ok) return NextResponse.json({ error: allowed.reason }, { status: 403 });

  const confirming = needsReceiptConfirm(slip, ctx.user.id);
  if (confirming && !f.received) {
    return NextResponse.json({ error: `Confirm you received ${formatCurrency(slip.amount)} before adding what you spent.` }, { status: 409 });
  }

  const isReturn = f.kind === "return";
  if (isReturn && slip.kind === "claim") return NextResponse.json({ error: "Nothing was given on a claim, so there is nothing to return." }, { status: 400 });
  if (!isReturn && !f.description) return NextResponse.json({ error: "Say what it was for." }, { status: 400 });
  if (f.kind === "no_bill" && !f.no_bill_reason) return NextResponse.json({ error: "Say why there is no bill." }, { status: 400 });
  if (isReturn) {
    if (!f.return_via) return NextResponse.json({ error: "Say how you are returning it." }, { status: 400 });
    if (f.return_via === "transfer" && !f.reference) return NextResponse.json({ error: "Enter the transfer reference." }, { status: 400 });
    const limit = returnLimit(slip.amount, slip.lines);
    if (f.amount > limit) return NextResponse.json({ error: `Only ${formatCurrency(limit)} is left to return on this slip.` }, { status: 400 });
  }

  if (f.task_spend_pr_id) {
    if (isReturn || slip.kind !== "cash") return NextResponse.json({ error: "A ticket spend goes on cash you were given." }, { status: 400 });
    const block = await pettySpendBlockReason(ctx.admin, f.task_spend_pr_id, f.amount);
    if (block.reason) return NextResponse.json({ error: block.reason }, { status: 422 });
    const ticket = await spendContext(block.issueId!);
    if ("error" in ticket || !ticket.canRaise) {
      return NextResponse.json({ error: "Only people working on this ticket can pay for it" }, { status: 403 });
    }
  }

  if (confirming) {
    const { error: confirmError } = await ctx.admin.from("petty_cash_slips")
      .update({ confirmed_at: new Date().toISOString() }).eq("id", id).is("confirmed_at", null);
    if (confirmError) return NextResponse.json({ error: confirmError.message }, { status: 500 });
  }

  const { data, error } = await ctx.admin.from("petty_cash_slip_lines").insert({
    ...(f.task_spend_pr_id ? { task_spend_pr_id: f.task_spend_pr_id } : {}),
    slip_id: id, kind: f.kind, amount: f.amount,
    description: f.description || (f.return_via === "transfer" ? "Unused money transferred back" : "Unused cash handed back"),
    no_bill_reason: f.kind === "no_bill" ? f.no_bill_reason : null,
    return_via: isReturn ? f.return_via : null,
    reference: isReturn ? f.reference || null : null,
    created_by: ctx.user.id,
  }).select("id").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  logAudit(ctx.supabase, { entityType: "pc_slip", entityId: id, action: "update", performedBy: ctx.user.id,
    changes: { line_added: { old: null, new: `${f.kind} ${f.amount}` }, ...(confirming ? { receipt_confirmed: { old: null, new: slip.amount } } : {}) } });
  return NextResponse.json({ data }, { status: 201 });
}
