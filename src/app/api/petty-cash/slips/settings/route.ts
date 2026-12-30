import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { slipContext } from "@/lib/petty-cash-slips-server";

/** GET — whether cash slips are switched on (the page decides which tabs to show). */
export async function GET() {
  const ctx = await slipContext({ allowDisabled: true });
  if (ctx instanceof NextResponse) return ctx;
  return NextResponse.json(ctx.settings);
}

const schema = z.object({ budget: z.number().min(0, "The limit cannot be negative").max(100_000_000) });

/** PATCH — admin sets the monthly spending limit. */
export async function PATCH(request: NextRequest) {
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  if (ctx.user.role !== "admin") return NextResponse.json({ error: "Only an admin can set the monthly limit." }, { status: 403 });
  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

  const { data, error } = await ctx.admin.from("app_settings")
    .update({ value: String(parsed.data.budget), updated_by: ctx.user.id })
    .eq("key", "petty_cash_monthly_budget").select("id").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  logAudit(ctx.supabase, { entityType: "app_setting", entityId: data.id, action: "update", performedBy: ctx.user.id,
    changes: { petty_cash_monthly_budget: { old: ctx.settings.budget, new: parsed.data.budget } } });
  return NextResponse.json({ success: true });
}
