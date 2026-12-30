import { NextRequest, NextResponse } from "next/server";
import { logAudit } from "@/lib/audit";
import { canEditLines } from "@/lib/petty-cash-slips";
import { loadSlip, slipContext } from "@/lib/petty-cash-slips-server";

/** DELETE — remove a line that has not been sent (or was sent back). */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string; lineId: string }> }) {
  const { id, lineId } = await params;
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  const slip = await loadSlip(ctx, id);
  if (!slip) return NextResponse.json({ error: "Slip not found" }, { status: 404 });
  const allowed = canEditLines(ctx.user.role, ctx.user.id, slip);
  if (!allowed.ok) return NextResponse.json({ error: allowed.reason }, { status: 403 });

  const { data } = await ctx.admin.from("petty_cash_slip_lines").delete()
    .eq("id", lineId).eq("slip_id", id).in("status", ["draft", "sent_back"]).select("id");
  if (!data?.length) return NextResponse.json({ error: "A line already sent to Accounts cannot be removed." }, { status: 409 });

  logAudit(ctx.supabase, { entityType: "pc_slip", entityId: id, action: "update", performedBy: ctx.user.id,
    changes: { line_removed: { old: lineId, new: null } } });
  return NextResponse.json({ success: true });
}
