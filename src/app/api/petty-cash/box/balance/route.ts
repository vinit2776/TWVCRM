import { NextResponse } from "next/server";
import { slipContext } from "@/lib/petty-cash-slips-server";

/** Everyone who can record a cash payment to a vendor; office_admin cannot open the box itself. */
const ROLES = ["admin", "accounts", "office_admin"];

/** GET /api/petty-cash/box/balance — only the cash in the box, for the short-box warning. */
export async function GET() {
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  if (!ROLES.includes(ctx.user.role)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });

  const { data, error } = await ctx.admin.from("petty_cash_box_ledger")
    .select("balance_after").order("seq", { ascending: false }).limit(1);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ balance: Number(data?.[0]?.balance_after ?? 0), role: ctx.user.role });
}
