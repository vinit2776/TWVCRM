import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { canHandleCash } from "@/lib/petty-cash-slips";
import { slipContext } from "@/lib/petty-cash-slips-server";

const schema = z.object({
  line_ids: z.array(z.string().uuid()).min(1, "Tick at least one line").max(500),
  voucher_no: z.string().trim().min(1, "Enter the Tally voucher number").max(60),
});

/** POST — record that accepted lines were entered in Tally, under one voucher number. */
export async function POST(request: NextRequest) {
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  if (!canHandleCash(ctx.user.role)) return NextResponse.json({ error: "Only Accounts or Admin can post." }, { status: 403 });
  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

  const { data, error } = await ctx.admin.from("petty_cash_slip_lines")
    .update({ voucher_no: parsed.data.voucher_no, posted_by: ctx.user.id, posted_at: new Date().toISOString() })
    .in("id", parsed.data.line_ids).eq("status", "accepted").is("voucher_no", null).neq("kind", "return")
    .select("id, slip_id");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  for (const slipId of new Set((data ?? []).map((l) => l.slip_id))) {
    logAudit(ctx.supabase, { entityType: "pc_slip", entityId: slipId, action: "update", performedBy: ctx.user.id,
      changes: { tally_voucher: { old: null, new: parsed.data.voucher_no } } });
  }
  return NextResponse.json({ posted: data?.length ?? 0 });
}
