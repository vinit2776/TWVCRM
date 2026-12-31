import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { canReview } from "@/lib/petty-cash-slips";
import { loadSlip, rpcError, slipContext } from "@/lib/petty-cash-slips-server";

const schema = z.object({ reason: z.string().trim().min(3, "Say what was wrong").max(300) });

/** POST — an accepted line goes back to "To check", to be given another head or sent back. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string; lineId: string }> }) {
  const { id, lineId } = await params;
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const slip = await loadSlip(ctx, id);
  if (!slip?.lines.some((l) => l.id === lineId)) return NextResponse.json({ error: "Line not found" }, { status: 404 });
  const allowed = canReview(ctx.user.role, ctx.user.id, slip);
  if (!allowed.ok) return NextResponse.json({ error: allowed.reason }, { status: 403 });

  const { data: before } = await ctx.admin.from("petty_cash_slip_lines").select("voucher_no").eq("id", lineId).maybeSingle();
  const { error } = await ctx.admin.rpc("pc_reopen_line", { p_line_id: lineId, p_user: ctx.user.id, p_reason: parsed.data.reason });
  if (error) return rpcError(error.message);
  logAudit(ctx.supabase, { entityType: "pc_slip", entityId: id, action: "update", performedBy: ctx.user.id,
    changes: { line_reopened: { old: before?.voucher_no ? `accepted, Tally ${before.voucher_no}` : "accepted", new: parsed.data.reason } } });
  return NextResponse.json({ success: true });
}
