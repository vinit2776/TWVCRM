import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { createNotification, createNotificationsForUsers } from "@/lib/in-app-notifications";
import { PC_SLIP_METHODS, canHandleCash, todayIST, addDays } from "@/lib/petty-cash-slips";
import { loadSlips, rpcError, slipContext, usersWithRole } from "@/lib/petty-cash-slips-server";
import { formatCurrency, formatDate } from "@/lib/utils";

/**
 * GET /api/petty-cash/slips?scope=mine|all
 * "mine" is what you took. "all" (accounts/admin) is the cash desk, with this month's budget
 * and the people you can give to.
 */
export async function GET(request: NextRequest) {
  const ctx = await slipContext({ allowDisabled: true });
  if (ctx instanceof NextResponse) return ctx;
  if (!ctx.settings.enabled) return NextResponse.json({ enabled: false });

  const all = new URL(request.url).searchParams.get("scope") === "all";
  if (all && !canHandleCash(ctx.user.role)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });

  const slips = await loadSlips(ctx, all ? null : ctx.user.id);
  const base = { enabled: true, viewer: ctx.user, today: todayIST(), dueDays: ctx.settings.dueDays, slips };
  if (!all) return NextResponse.json(base);

  const [{ data: used }, { data: people }] = await Promise.all([
    ctx.admin.rpc("pc_slip_month_used"),
    ctx.admin.from("users").select("id, full_name, phone, role").eq("is_active", true).order("full_name"),
  ]);
  return NextResponse.json({ ...base, budget: { limit: ctx.settings.budget, used: Number(used ?? 0) }, people: people ?? [] });
}

const giveSchema = z.object({
  person_id: z.string().uuid().nullable().optional(),
  person_name: z.string().trim().max(120).optional(),
  person_phone: z.string().trim().max(20).optional(),
  amount: z.number().positive("Enter the amount").max(10_000_000),
  purpose: z.string().trim().min(3, "Say what it is for").max(500),
  method: z.enum(PC_SLIP_METHODS),
  reference: z.string().trim().max(120).optional(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/** POST /api/petty-cash/slips — give cash (or ask admin, when it passes the month's limit). */
export async function POST(request: NextRequest) {
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  if (!canHandleCash(ctx.user.role)) return NextResponse.json({ error: "Only Accounts or Admin can give petty cash." }, { status: 403 });

  const parsed = giveSchema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const f = parsed.data;

  let personName = f.person_name ?? "";
  if (f.person_id) {
    const { data: p } = await ctx.admin.from("users").select("full_name").eq("id", f.person_id).maybeSingle();
    if (!p) return NextResponse.json({ error: "That person was not found." }, { status: 400 });
    personName = p.full_name;
  }
  if (!personName) return NextResponse.json({ error: "Say who is taking the money." }, { status: 400 });

  const due = f.due_date ?? addDays(todayIST(), ctx.settings.dueDays);
  if (due < todayIST()) return NextResponse.json({ error: "The date to account by cannot be in the past." }, { status: 400 });

  const { data, error } = await ctx.admin.rpc("pc_create_slip", {
    p_person_id: f.person_id ?? null, p_person_name: personName, p_person_phone: f.person_phone || null,
    p_amount: f.amount, p_purpose: f.purpose, p_method: f.method, p_reference: f.reference || null,
    p_due_date: due, p_created_by: ctx.user.id,
  });
  if (error) return rpcError(error.message);
  const slip = data as { id: string; slip_number: string; status: string };

  logAudit(ctx.supabase, { entityType: "pc_slip", entityId: slip.id, action: "create", performedBy: ctx.user.id,
    changes: { amount: { old: null, new: f.amount }, person: { old: null, new: personName }, status: { old: null, new: slip.status } } });

  if (slip.status === "waiting_admin") {
    await createNotificationsForUsers((await usersWithRole(ctx.admin, ["admin"])).filter((id) => id !== ctx.user.id), {
      type: "petty_cash_slip_approval", title: `Petty cash past the monthly limit: ${formatCurrency(f.amount)}`,
      body: `${ctx.user.full_name} wants to give ${personName} ${formatCurrency(f.amount)} for ${f.purpose}.`,
      url: "/petty-cash?tab=cash-desk", entityType: "pc_slip", entityId: slip.id,
    });
  } else if (f.person_id) {
    await createNotification({
      userId: f.person_id, type: "petty_cash_slip_given", title: `You were given ${formatCurrency(f.amount)} petty cash`,
      body: `${f.purpose}. Confirm you received it, and send your bills by ${formatDate(due)}.`,
      url: "/petty-cash?tab=my-cash", entityType: "pc_slip", entityId: slip.id,
    });
  }
  return NextResponse.json({ data: slip }, { status: 201 });
}
