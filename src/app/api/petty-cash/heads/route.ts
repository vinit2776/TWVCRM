import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { canHandleCash } from "@/lib/petty-cash-slips";
import { slipContext, type SlipContext } from "@/lib/petty-cash-slips-server";

async function handler(): Promise<SlipContext | NextResponse> {
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  if (!canHandleCash(ctx.user.role)) return NextResponse.json({ error: "Only Accounts or Admin manage accounting heads." }, { status: 403 });
  return ctx;
}

const duplicate = (code?: string) => code === "23505";
const DUPLICATE_MESSAGE = "That head already exists. Pick it from the list, or show it again if it is hidden.";

/** GET — every accounting head with how many lines use it. */
export async function GET() {
  const ctx = await handler();
  if (ctx instanceof NextResponse) return ctx;
  const { data, error } = await ctx.admin.from("petty_cash_heads")
    .select("id, name, tally_ledger_name, is_active, lines:petty_cash_slip_lines(count)").order("name");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({
    data: (data ?? []).map((h) => ({ ...h, lines: (h.lines as unknown as { count: number }[])?.[0]?.count ?? 0 })),
  });
}

const createSchema = z.object({
  name: z.string().trim().min(2, "Give the head a name").max(100),
  tally_ledger_name: z.string().trim().max(200).optional(),
});

/** POST — add a head. Accounts can do this whenever they need one. */
export async function POST(request: NextRequest) {
  const ctx = await handler();
  if (ctx instanceof NextResponse) return ctx;
  const parsed = createSchema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const { data, error } = await ctx.admin.from("petty_cash_heads")
    .insert({ name: parsed.data.name, tally_ledger_name: parsed.data.tally_ledger_name || null, created_by: ctx.user.id })
    .select("id, name").single();
  if (error) return NextResponse.json({ error: duplicate(error.code) ? DUPLICATE_MESSAGE : error.message }, { status: duplicate(error.code) ? 409 : 500 });
  logAudit(ctx.supabase, { entityType: "pc_slip", entityId: data.id, action: "create", performedBy: ctx.user.id,
    changes: { accounting_head: { old: null, new: data.name } } });
  return NextResponse.json({ data }, { status: 201 });
}

const updateSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(2).max(100).optional(),
  tally_ledger_name: z.string().trim().max(200).nullable().optional(),
  is_active: z.boolean().optional(),
});

/** PATCH — rename, set the Tally ledger name, or hide. Heads are never deleted. */
export async function PATCH(request: NextRequest) {
  const ctx = await handler();
  if (ctx instanceof NextResponse) return ctx;
  const parsed = updateSchema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const { id, ...changes } = parsed.data;
  const { error } = await ctx.admin.from("petty_cash_heads")
    .update({ ...changes, ...(changes.tally_ledger_name === "" ? { tally_ledger_name: null } : {}) }).eq("id", id);
  if (error) return NextResponse.json({ error: duplicate(error.code) ? DUPLICATE_MESSAGE : error.message }, { status: duplicate(error.code) ? 409 : 500 });
  logAudit(ctx.supabase, { entityType: "pc_slip", entityId: id, action: "update", performedBy: ctx.user.id,
    changes: { accounting_head: { old: null, new: JSON.stringify(changes) } } });
  return NextResponse.json({ success: true });
}
