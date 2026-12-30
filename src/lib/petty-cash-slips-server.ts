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

export interface SlipSettings { enabled: boolean; budget: number; dueDays: number }

/** Read directly (no cache): switching the feature on or changing the limit must apply at once. */
export async function getSlipSettings(admin: SupabaseClient): Promise<SlipSettings> {
  const { data } = await admin.from("app_settings").select("key, value")
    .in("key", ["petty_cash_slips_enabled", "petty_cash_monthly_budget", "petty_cash_due_days"]);
  const v = Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
  return {
    enabled: v.petty_cash_slips_enabled === "true",
    budget: Number(v.petty_cash_monthly_budget) || 0,
    dueDays: Number(v.petty_cash_due_days) || 7,
  };
}

/** Once cash slips are on, nothing new may enter the old books: it would bypass the cash box. */
export async function oldPettyCashBlocked(): Promise<NextResponse | null> {
  const { enabled } = await getSlipSettings(createAdminClient());
  return enabled
    ? NextResponse.json({ error: "Petty cash has moved to cash slips. Use Petty Cash → My spends." }, { status: 409 })
    : null;
}

/** Signed-in user plus settings. Refuses while the feature is switched off, unless told not to. */
export async function slipContext(opts: { allowDisabled?: boolean } = {}): Promise<SlipContext | NextResponse> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role, full_name").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });
  const admin = createAdminClient();
  const settings = await getSlipSettings(admin);
  if (!settings.enabled && !opts.allowDisabled) {
    return NextResponse.json({ error: "Cash slips are not switched on yet." }, { status: 404 });
  }
  return { supabase, admin, user: dbUser, settings };
}

const SELECT = `*,
  creator:users!petty_cash_slips_created_by_fkey(full_name),
  giver:users!petty_cash_slips_given_by_fkey(full_name),
  lines:petty_cash_slip_lines(*, head:petty_cash_heads!petty_cash_slip_lines_head_id_fkey(name),
    adder:users!petty_cash_slip_lines_created_by_fkey(full_name),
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
        // Named only when somebody else entered it for the person who took the money.
        added_by_name: l.created_by === row.person_id ? null : l.adder?.full_name ?? null,
      })),
  };
}

export async function loadSlips(ctx: SlipContext, personId: string | null): Promise<PcSlip[]> {
  let q = ctx.admin.from("petty_cash_slips").select(SELECT).order("created_at", { ascending: false }).limit(1000);
  if (personId) q = q.eq("person_id", personId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []).map(toSlip);
}

export async function loadSlip(ctx: SlipContext, id: string): Promise<PcSlip | null> {
  const { data } = await ctx.admin.from("petty_cash_slips").select(SELECT).eq("id", id).maybeSingle();
  return data ? toSlip(data) : null;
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
  REASON_REQUIRED: [400, "Say what is wrong, so they can fix it."],
  BOX_SHORT: [409, "There is not enough cash in the box. Pay by UPI or bank transfer, or request more cash."],
  ALREADY_POSTED: [409, "This is already entered in Tally, so it cannot be changed here."],
  HAS_ACCEPTED: [409, "A bill or returned cash on this slip is already accepted. Reopen it first, under Accounted."],
  ALREADY_PAID_BACK: [409, "This slip has already been paid back, so its bills cannot be reopened."],
  COUNT_REASON: [400, "The count does not match. Say why."],
  NEEDS_APPROVAL: [409, "Paying this passes the month's limit. Send it to admin for approval first."],
};

export function rpcError(message: string): NextResponse {
  const hit = Object.entries(RPC_ERRORS).find(([code]) => message.includes(code));
  return NextResponse.json({ error: hit ? hit[1][1] : message }, { status: hit ? hit[1][0] : 500 });
}
