// What counts as petty cash spend, for Analytics, the day book and the weekly digest.
//
// A spend is an accepted cash-slip line that is not returned money, on a slip that was not cancelled.
// The old cash books are closed; their approved expenses are added only so past periods still show.
import type { SupabaseClient } from "@supabase/supabase-js";

export interface SpendRow {
  ref: string;
  date: string; // YYYY-MM-DD
  amount: number;
  description: string;
  head: string | null;
  person_id: string | null;
  person: string;
}

export interface SpendQuery {
  from?: string;
  to?: string;
  /** Only this user's own spending. */
  personId?: string;
  /** "given": the day the money was given (Analytics). "accepted": the day Accounts accepted it (emails). */
  by: "given" | "accepted";
}

type One<T> = T | T[] | null;
const one = <T,>(v: One<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v);
const istDate = (at: string) => new Date(new Date(at).getTime() + 330 * 60_000).toISOString().slice(0, 10);
const PAGE = 1000;

async function all<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let at = 0; ; at += PAGE) {
    const { data, error } = await page(at, at + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

interface SlipSpend {
  id: string;
  amount: number | string;
  description: string;
  reviewed_at: string | null;
  head: One<{ name: string }>;
  slip: One<{ slip_number: string; person_id: string | null; person_name: string; given_at: string | null; created_at: string }>;
}

async function slipSpend(admin: SupabaseClient, q: SpendQuery): Promise<SpendRow[]> {
  const rows = await all<SlipSpend>((a, b) => {
    let query = admin.from("petty_cash_slip_lines")
      .select(`id, amount, description, reviewed_at,
        head:petty_cash_heads!petty_cash_slip_lines_head_id_fkey(name),
        slip:petty_cash_slips!inner(slip_number, person_id, person_name, status, given_at, created_at)`)
      .eq("status", "accepted").neq("kind", "return").neq("slip.status", "cancelled");
    if (q.personId) query = query.eq("slip.person_id", q.personId);
    if (q.by === "accepted") {
      if (q.from) query = query.gte("reviewed_at", `${q.from}T00:00:00+05:30`);
      if (q.to) query = query.lte("reviewed_at", `${q.to}T23:59:59.999+05:30`);
    }
    return query.order("id").range(a, b);
  });
  return rows.flatMap((r) => {
    const slip = one(r.slip);
    if (!slip) return [];
    const at = q.by === "accepted" ? r.reviewed_at : (slip.given_at ?? slip.created_at);
    const date = istDate(at ?? slip.created_at);
    // The day money was given lives on the slip, with a fallback, so it is filtered here.
    if (q.by === "given" && ((q.from && date < q.from) || (q.to && date > q.to))) return [];
    return [{
      ref: slip.slip_number, date, amount: Number(r.amount), description: r.description,
      head: one(r.head)?.name ?? null, person_id: slip.person_id, person: slip.person_name,
    }];
  });
}

interface OldSpend {
  entry_number: string;
  date: string;
  amount: number | string;
  description: string;
  submitted_by: string;
  category: One<{ name: string }>;
  submitter: One<{ full_name: string }>;
}

async function oldBookSpend(admin: SupabaseClient, q: SpendQuery): Promise<SpendRow[]> {
  const rows = await all<OldSpend>((a, b) => {
    let query = admin.from("petty_cash_entries")
      .select(`entry_number, date, amount, description, submitted_by,
        category:petty_cash_categories!petty_cash_entries_category_id_fkey(name),
        submitter:users!petty_cash_entries_submitted_by_fkey(full_name)`)
      .eq("status", "approved");
    if (q.personId) query = query.eq("submitted_by", q.personId);
    if (q.from) query = query.gte("date", q.from);
    if (q.to) query = query.lte("date", q.to);
    return query.order("entry_number").range(a, b);
  });
  return rows.map((r) => ({
    ref: r.entry_number, date: String(r.date).slice(0, 10), amount: Number(r.amount), description: r.description,
    head: one(r.category)?.name ?? null, person_id: r.submitted_by, person: one(r.submitter)?.full_name ?? "Unknown",
  }));
}

/** Newest first. */
export async function loadSpend(admin: SupabaseClient, q: SpendQuery): Promise<SpendRow[]> {
  const [slips, old] = await Promise.all([slipSpend(admin, q), oldBookSpend(admin, q)]);
  return [...slips, ...old].sort((a, b) => b.date.localeCompare(a.date) || b.ref.localeCompare(a.ref));
}
