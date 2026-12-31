import { needsSpendApproval } from "@/lib/petty-cash-slips";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import type { PcSlip } from "@/lib/petty-cash-slips";

export interface SlipContext {
  supabase: Awaited<ReturnType<typeof createClient>>;
  admin: SupabaseClient;
  user: { id: string; role: string; full_name: string };
  settings: SlipSettings;
}

export interface SlipSettings { budget: number; dueDays: number; approvalAbove: number }

/** Read directly (no cache): changing the limit must apply at once. */
export async function getSlipSettings(admin: SupabaseClient): Promise<SlipSettings> {
  const { data } = await admin.from("app_settings").select("key, value")
    .in("key", ["petty_cash_monthly_budget", "petty_cash_due_days", "petty_cash_line_approval_above"]);
  const v = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
  return {
    budget: Number(v.petty_cash_monthly_budget) || 0,
    dueDays: Number(v.petty_cash_due_days) || 7,
    approvalAbove: Number(v.petty_cash_line_approval_above) || 5000,
  };
}

/** Signed-in user plus settings. */
export async function slipContext(): Promise<SlipContext | NextResponse> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role, full_name").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });
  const admin = createAdminClient();
  const settings = await getSlipSettings(admin);
  return { supabase, admin, user: dbUser, settings };
}

const SELECT = `*,
  creator:users!petty_cash_slips_created_by_fkey(full_name),
  giver:users!petty_cash_slips_given_by_fkey(full_name),
  lines:petty_cash_slip_lines(*, head:petty_cash_heads!petty_cash_slip_lines_head_id_fkey(name),
    adder:users!petty_cash_slip_lines_created_by_fkey(full_name),
    reviewer:users!petty_cash_slip_lines_reviewed_by_fkey(full_name),
    approver:users!petty_cash_slip_lines_approved_by_fkey(full_name),
    attachments:petty_cash_attachments!petty_cash_attachments_slip_line_id_fkey(id))`;

type Named = { full_name?: string } | { full_name?: string }[] | null;
const name = (v: Named) => (Array.isArray(v) ? v[0]?.full_name : v?.full_name) ?? null;

/* eslint-disable @typescript-eslint/no-explicit-any -- raw PostgREST rows with embeds */
export function toSlip(row: any): PcSlip {
  return {
    ...row,
    amount: Number(row.amount),
    over_budget_by: row.over_budget_by == null ? null : Number(row.over_budget_by),
    payback_amount: row.payback_amount == null ? null : Number(row.payback_amount),
    created_by_name: name(row.creator),
    given_by_name: name(row.giver),
    lines: ((row.lines ?? []) as any[])
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((l) => ({
        ...l, amount: Number(l.amount), attachment_count: l.attachments?.length ?? 0, head_name: l.head?.name ?? null,
        reviewed_by_name: name(l.reviewer ?? null),
        approved_by_name: name(l.approver ?? null),
        // Named only when somebody else entered it for the person who took the money.
        added_by_name: l.created_by === row.person_id ? null : l.adder?.full_name ?? null,
      })),
  };
}

/** Slips by id, newest first. Asked for in batches so the address stays short. */
export async function loadSlipsByIds(ctx: SlipContext, ids: string[]): Promise<PcSlip[]> {
  const found: { created_at: string }[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await ctx.admin.from("petty_cash_slips").select(SELECT).in("id", ids.slice(i, i + 100));
    if (error) throw new Error(error.message);
    found.push(...(data ?? []));
  }
  return markReused(ctx, found.sort((a, b) => b.created_at.localeCompare(a.created_at)).map(toSlip));
}

/**
 * Only what still needs someone: unfinished slips, and finished ones with a spend not yet in Tally.
 * Finished history is read a month at a time (the history route), so this stays small and nothing
 * pending can drop off the end.
 */
export async function loadSlips(ctx: SlipContext, personId: string | null): Promise<PcSlip[]> {
  const ids = new Set<string>();
  const collect = async (page: (from: number) => PromiseLike<{ data: Record<string, unknown>[] | null; error: { message: string } | null }>, key: string) => {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await page(from);
      if (error) throw new Error(error.message);
      for (const r of data ?? []) ids.add(r[key] as string);
      if ((data?.length ?? 0) < 1000) return;
    }
  };
  await collect((from) => {
    let q = ctx.admin.from("petty_cash_slips").select("id")
      .in("status", ["waiting_admin", "ready", "with_person", "sent", "to_repay"]);
    if (personId) q = q.eq("person_id", personId);
    return q.order("id").range(from, from + 999);
  }, "id");
  if (!personId) {
    await collect((from) => ctx.admin.from("petty_cash_line_search").select("slip_id")
      .eq("line_status", "accepted").is("voucher_no", null).neq("line_kind", "return").neq("slip_status", "cancelled")
      .order("line_id").range(from, from + 999), "slip_id");
  }
  return loadSlipsByIds(ctx, [...ids]);
}

export async function loadSlip(ctx: SlipContext, id: string): Promise<PcSlip | null> {
  const { data } = await ctx.admin.from("petty_cash_slips").select(SELECT).eq("id", id).maybeSingle();
  return data ? (await markReused(ctx, [toSlip(data)]))[0] : null;
}

/** Flags rejected lines that already have a copy (which may sit on another slip). */
async function markReused(ctx: SlipContext, slips: PcSlip[]): Promise<PcSlip[]> {
  for (const s of slips) {
    for (const l of s.lines) l.needs_approval = needsSpendApproval(l, s.kind, ctx.settings.approvalAbove);
  }
  const rejected = slips.flatMap((s) => s.lines).filter((l) => l.status === "sent_back");
  for (let i = 0; i < rejected.length; i += 100) {
    const batch = rejected.slice(i, i + 100);
    const { data, error } = await ctx.admin.from("petty_cash_slip_lines").select("reused_from_id")
      .in("reused_from_id", batch.map((l) => l.id));
    if (error) throw new Error(error.message);
    const used = new Set((data ?? []).map((r) => r.reused_from_id as string));
    for (const l of batch) l.reused = used.has(l.id);
  }
  return slips;
}

export async function usersWithRole(admin: SupabaseClient, roles: string[]): Promise<string[]> {
  const { data } = await admin.from("users").select("id").in("role", roles).eq("is_active", true);
  return (data ?? []).map((u) => u.id as string);
}

const RPC_ERRORS: Record<string, [number, string]> = {
  SELF_GIVE: [403, "You cannot give petty cash to yourself. Ask another person in Accounts."],
  SELF_DECIDE: [403, "You cannot approve money that is for yourself."],
  SLIP_CHANGED: [409, "Someone else just changed this slip. Refresh to see where it is."],
  REFERENCE_REQUIRED: [400, "Enter the transaction reference for a UPI or bank transfer."],
  SELF_CHECK: [403, "This is your own spending, so someone else must check it."],
  HEAD_REQUIRED: [400, "Choose an accounting head before accepting."],
  REASON_REQUIRED: [400, "Say why it is rejected. The person will read it."],
  ALREADY_REUSED: [409, "This rejected line has already been used again."],
  RETURN_TOO_BIG: [409, "That is more than is left to return."],
  BOX_SHORT: [409, "There is not enough cash in the box. Pay by UPI or bank transfer, or request more cash."],
  ALREADY_POSTED: [409, "This is already entered in Tally, so it cannot be changed here."],
  HAS_ACCEPTED: [409, "A bill or returned cash on this slip is already accepted. Reopen it first, under Accounted."],
  ALREADY_PAID_BACK: [409, "This slip has already been paid back, so its bills cannot be reopened."],
  COUNT_REASON: [400, "The count does not match. Say why."],
  NEEDS_LINE_APPROVAL: [409, "An admin or manager must approve this spend first."],
  NOT_APPROVER: [403, "You are not allowed to do this."],
  NEEDS_APPROVAL: [409, "Paying this passes the month's limit. Send it to admin for approval first."],
};

export function rpcError(message: string): NextResponse {
  const hit = Object.entries(RPC_ERRORS).find(([code]) => message.includes(code));
  return NextResponse.json({ error: hit ? hit[1][1] : message }, { status: hit ? hit[1][0] : 500 });
}

/** Records the Tally voucher number against accepted lines that have none. */
export async function saveVoucher(ctx: SlipContext, lineIds: string[], voucher: string) {
  const { error } = await ctx.admin.from("petty_cash_slip_lines")
    .update({ voucher_no: voucher, posted_by: ctx.user.id, posted_at: new Date().toISOString() })
    .in("id", lineIds).eq("status", "accepted").is("voucher_no", null).neq("kind", "return");
  if (error) console.error("petty cash voucher not saved:", error.message);
}
