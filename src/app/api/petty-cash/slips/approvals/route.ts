import { NextResponse } from "next/server";
import { canApproveSpend } from "@/lib/petty-cash-slips";
import { loadSlipsByIds, slipContext } from "@/lib/petty-cash-slips-server";

/** GET — large spends waiting for this admin or manager. Their own are left out. */
export async function GET() {
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  if (!canApproveSpend(ctx.user.role)) return NextResponse.json({ items: [] });
  const { data, error } = await ctx.admin.from("petty_cash_slip_lines").select("slip_id")
    .eq("status", "sent").is("approved_at", null).gt("amount", ctx.settings.approvalAbove).limit(200);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const slips = await loadSlipsByIds(ctx, [...new Set((data ?? []).map((r) => r.slip_id as string))]);
  const items = slips.filter((s) => s.person_id !== ctx.user.id).flatMap((s) =>
    s.lines.filter((l) => l.status === "sent" && l.needs_approval).map((line) => ({
      slip_id: s.id, person_name: s.person_name, line,
    })));
  return NextResponse.json({ items });
}
