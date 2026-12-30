import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { canRequestCash, type PcBoxRequest } from "@/lib/petty-cash-box";
import { canHandleCash } from "@/lib/petty-cash-slips";
import { slipContext, usersWithRole } from "@/lib/petty-cash-slips-server";
import { formatCurrency } from "@/lib/utils";

type Named = { full_name?: string } | { full_name?: string }[] | null;
const name = (v: Named) => (Array.isArray(v) ? v[0]?.full_name : v?.full_name) ?? null;

/** GET /api/petty-cash/box — cash in the box, its requests and its history. Accounts and Admin only. */
export async function GET() {
  const ctx = await slipContext({ allowDisabled: true });
  if (ctx instanceof NextResponse) return ctx;
  if (!canHandleCash(ctx.user.role)) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  if (!ctx.settings.enabled) return NextResponse.json({ enabled: false });

  const [requests, entries, counts] = await Promise.all([
    ctx.admin.from("petty_cash_box_requests")
      .select(`*, requester:users!petty_cash_box_requests_requested_by_fkey(full_name),
        decider:users!petty_cash_box_requests_decided_by_fkey(full_name)`)
      .order("created_at", { ascending: false }).limit(20),
    ctx.admin.from("petty_cash_box_ledger").select("seq, amount, balance_after, description, created_at")
      .order("seq", { ascending: false }).limit(50),
    ctx.admin.from("petty_cash_box_counts")
      .select("id, counted, expected, reason, status, created_at, decision_note, counted_by, counter:users!petty_cash_box_counts_counted_by_fkey(full_name)")
      .order("created_at", { ascending: false }).limit(1),
  ]);
  const error = requests.error ?? entries.error;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({
    enabled: true,
    viewer: { id: ctx.user.id, role: ctx.user.role },
    balance: Number(entries.data?.[0]?.balance_after ?? 0),
    entries: (entries.data ?? []).map((e) => ({ ...e, amount: Number(e.amount), balance_after: Number(e.balance_after) })),
    lastCount: (() => {
      const c = counts.data?.[0];
      return c ? { ...c, counted: Number(c.counted), expected: Number(c.expected), counted_by_name: name(c.counter) } : null;
    })(),
    requests: (requests.data ?? []).map((r) => ({
      ...r, amount: Number(r.amount), requested_by_name: name(r.requester), decided_by_name: name(r.decider),
    })) as PcBoxRequest[],
  });
}

const schema = z.object({
  amount: z.number().positive("Enter the amount").max(10_000_000),
  reason: z.string().trim().min(3, "Say why it is needed").max(500),
});

/** POST /api/petty-cash/box — Accounts ask for more cash. */
export async function POST(request: NextRequest) {
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  if (!canRequestCash(ctx.user.role)) return NextResponse.json({ error: "Only Accounts can request cash for the box." }, { status: 403 });
  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

  const { data, error } = await ctx.admin.from("petty_cash_box_requests")
    .insert({ ...parsed.data, requested_by: ctx.user.id }).select("id, request_number").single();
  if (error?.code === "23505") return NextResponse.json({ error: "A request is already in progress. Finish or cancel it first." }, { status: 409 });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  logAudit(ctx.supabase, { entityType: "pc_box_request", entityId: data.id, action: "create", performedBy: ctx.user.id,
    changes: { amount: { old: null, new: parsed.data.amount }, status: { old: null, new: "waiting" } } });
  await createNotificationsForUsers(await usersWithRole(ctx.admin, ["admin"]), {
    type: "petty_cash_box_approval", title: `Petty cash top-up requested: ${formatCurrency(parsed.data.amount)}`,
    body: `${ctx.user.full_name}: ${parsed.data.reason}`, url: "/approvals",
    entityType: "pc_box_request", entityId: data.id,
  });
  return NextResponse.json({ data }, { status: 201 });
}
