import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { canGiveCash } from "@/lib/petty-cash-slips";
import { rpcError, saveVoucher, slipContext, usersWithRole } from "@/lib/petty-cash-slips-server";
import { formatCurrency } from "@/lib/utils";

const schema = z.object({
  amount: z.number().positive("Enter the amount").max(10_000_000),
  purpose: z.string().trim().min(3, "Say what it was for").max(500),
  head_id: z.string().uuid("Choose an accounting head"),
  has_bill: z.boolean(),
  voucher_no: z.string().trim().max(60).optional(),
});

/** POST — Accounts paid something straight from the cash box (or asks admin, past the month's limit). */
export async function POST(request: NextRequest) {
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  if (!canGiveCash(ctx.user.role)) return NextResponse.json({ error: "Only Accounts can spend from the box. They hold the cash." }, { status: 403 });
  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const f = parsed.data;

  // Required when it is paid now. Past a limit it waits for an admin, and the number comes when it is paid.
  const { data: used } = await ctx.admin.rpc("pc_slip_month_used");
  const waits = f.amount > ctx.settings.approvalAbove || f.amount > ctx.settings.budget - Number(used ?? 0);
  if (!waits && !f.voucher_no) return NextResponse.json({ error: "Enter the Tally voucher number." }, { status: 400 });

  const { data, error } = await ctx.admin.rpc("pc_create_box_spend", {
    p_amount: f.amount, p_purpose: f.purpose, p_head_id: f.head_id, p_has_bill: f.has_bill, p_user: ctx.user.id,
  });
  if (error) return rpcError(error.message);
  const spend = data as { id: string; line_id: string; slip_number: string; status: string };

  if (spend.status === "cleared" && f.voucher_no) await saveVoucher(ctx, [spend.line_id], f.voucher_no);

  logAudit(ctx.supabase, { entityType: "pc_slip", entityId: spend.id, action: "create", performedBy: ctx.user.id,
    changes: { spent_from_box: { old: null, new: f.amount }, status: { old: null, new: spend.status } } });

  if (spend.status === "waiting_admin") {
    await createNotificationsForUsers((await usersWithRole(ctx.admin, ["admin"])).filter((id) => id !== ctx.user.id), {
      type: "petty_cash_slip_approval", title: `Petty cash past the monthly limit: ${formatCurrency(f.amount)}`,
      body: `${ctx.user.full_name} wants to spend ${formatCurrency(f.amount)} from the box for ${f.purpose}.`,
      url: "/petty-cash?tab=cash-desk", entityType: "pc_slip", entityId: spend.id,
    });
  }
  return NextResponse.json({ data: spend }, { status: 201 });
}
