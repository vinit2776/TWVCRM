import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { canHandleCash } from "@/lib/petty-cash-slips";
import { rpcError, slipContext, usersWithRole } from "@/lib/petty-cash-slips-server";
import { formatCurrency } from "@/lib/utils";

const schema = z.object({
  counted: z.number().min(0, "Enter what you counted").max(10_000_000),
  reason: z.string().trim().max(300).optional(),
});

/** POST /api/petty-cash/box/count — what the notes add up to. A difference waits for an admin. */
export async function POST(request: NextRequest) {
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  if (!canHandleCash(ctx.user.role)) return NextResponse.json({ error: "Only Accounts or Admin count the box." }, { status: 403 });
  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

  const { data, error } = await ctx.admin.rpc("pc_box_count", {
    p_counted: parsed.data.counted, p_reason: parsed.data.reason ?? null, p_user: ctx.user.id, p_is_admin: ctx.user.role === "admin",
  });
  if (error?.code === "23505") return NextResponse.json({ error: "A count is already waiting for admin. It has to be decided first." }, { status: 409 });
  if (error) return rpcError(error.message);
  const result = data as { id: string; status: "matched" | "waiting" | "approved"; expected: number };
  logAudit(ctx.supabase, { entityType: "pc_box_request", entityId: result.id, action: "create", performedBy: ctx.user.id,
    changes: { box_count: { old: Number(result.expected), new: parsed.data.counted } } });
  if (result.status === "waiting") {
    await createNotificationsForUsers(await usersWithRole(ctx.admin, ["admin"]), {
      type: "petty_cash_box_approval", title: `Cash box count differs: ${formatCurrency(parsed.data.counted)} counted`,
      body: `Records show ${formatCurrency(Number(result.expected))}. ${ctx.user.full_name}: ${parsed.data.reason}`, url: "/approvals",
      entityType: "pc_box_request", entityId: result.id,
    });
  }
  return NextResponse.json({ data: result }, { status: 201 });
}
