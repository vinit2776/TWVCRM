import { NextRequest, NextResponse } from "next/server";
import { logAudit } from "@/lib/audit";
import { canHandleCash } from "@/lib/petty-cash-slips";
import { loadSlip, rpcError, slipContext } from "@/lib/petty-cash-slips-server";
import { pettySpendBlockReason } from "@/lib/task-spend-server";

/** POST — copy a rejected line, with its attachments, into a new unsent one. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string; lineId: string }> }) {
  const { id, lineId } = await params;
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  const slip = await loadSlip(ctx, id);
  const line = slip?.lines.find((l) => l.id === lineId);
  if (!slip || !line) return NextResponse.json({ error: "Line not found" }, { status: 404 });
  if (slip.person_id !== ctx.user.id && !canHandleCash(ctx.user.role)) {
    return NextResponse.json({ error: "Only the person who took the money, or Accounts, can do this." }, { status: 403 });
  }

  // A ticket spend may have been covered another way since the rejection, so the approval is checked again.
  const prId = (line as { task_spend_pr_id?: string | null }).task_spend_pr_id;
  if (prId) {
    const block = await pettySpendBlockReason(ctx.admin, prId, Number(line.amount));
    if (block.reason) return NextResponse.json({ error: block.reason }, { status: 422 });
  }

  const { data, error } = await ctx.admin.rpc("pc_reuse_line", { p_line_id: lineId, p_user: ctx.user.id });
  if (error) return rpcError(error.message);
  logAudit(ctx.supabase, { entityType: "pc_slip", entityId: data as string, action: "update", performedBy: ctx.user.id,
    changes: { line_used_again: { old: lineId, new: `${line.kind} ${line.amount}` } } });
  return NextResponse.json({ data: { slip_id: data } }, { status: 201 });
}
