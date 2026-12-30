import { NextRequest, NextResponse } from "next/server";
import { canHandleCash, todayIST } from "@/lib/petty-cash-slips";
import { PC_PAGE_SIZE, isMonth, monthRange, searchPattern, type PcSearchRow } from "@/lib/petty-cash-history";
import { loadSlipsByIds, slipContext } from "@/lib/petty-cash-slips-server";

const COLUMNS = "slip_id, line_id, slip_number, person_id, person_name, slip_kind, slip_status, purpose, paid_back_at, slip_date, amount, description, line_kind, line_status, voucher_no, head_name";

/**
 * GET /api/petty-cash/slips/history?view=search|accounted|box|past|ledger&month=YYYY-MM&page=1
 * One page of history. search takes q (every month) and scope=all for accounts/admin; everyone else
 * only ever sees their own.
 */
export async function GET(request: NextRequest) {
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  const sp = new URL(request.url).searchParams;
  const view = sp.get("view") ?? "search";
  const page = Math.max(1, Number(sp.get("page")) || 1);
  const month = sp.get("month") ?? todayIST().slice(0, 7);
  if (!isMonth(month)) return NextResponse.json({ error: "Pick a month" }, { status: 400 });
  const handler = canHandleCash(ctx.user.role);
  const { start, end, startAt, endAt } = monthRange(month);
  const from = (page - 1) * PC_PAGE_SIZE;
  const to = from + PC_PAGE_SIZE - 1;
  const fail = (message: string) => NextResponse.json({ error: message }, { status: 500 });
  const rows = (data: unknown) => ((data ?? []) as PcSearchRow[]).map((r) => ({ ...r, amount: Number(r.amount) }));

  if (view === "search") {
    const q = (sp.get("q") ?? "").trim().slice(0, 100);
    if (q.length < 2) return NextResponse.json({ data: [], total: 0 });
    let query = ctx.admin.from("petty_cash_line_search").select(COLUMNS, { count: "exact" })
      .ilike("search_text", searchPattern(q));
    if (!(sp.get("scope") === "all" && handler)) query = query.eq("person_id", ctx.user.id);
    const { data, error, count } = await query.order("entry_at", { ascending: false }).order("slip_id").range(from, to);
    if (error) return fail(error.message);
    return NextResponse.json({ data: rows(data), total: count ?? 0 });
  }

  // Your own finished slips for a month.
  if (view === "past") {
    const { data, error, count } = await ctx.admin.from("petty_cash_slips").select("id", { count: "exact" })
      .eq("person_id", ctx.user.id).in("status", ["cleared", "cancelled", "rejected"])
      .or(`and(given_at.gte.${startAt},given_at.lt.${endAt}),and(given_at.is.null,created_at.gte.${startAt},created_at.lt.${endAt})`)
      .order("created_at", { ascending: false }).range(from, to);
    if (error) return fail(error.message);
    return NextResponse.json({ data: await loadSlipsByIds(ctx, (data ?? []).map((s) => s.id as string)), total: count ?? 0 });
  }

  if (!handler) return NextResponse.json({ error: "Not allowed" }, { status: 403 });

  if (view === "accounted") {
    const base = () => ctx.admin.from("petty_cash_line_search").select(COLUMNS, { count: "exact" })
      .eq("line_status", "accepted").neq("slip_status", "cancelled").gte("slip_date", start).lt("slip_date", end);
    const { data, error, count } = await base().order("entry_at", { ascending: false }).order("line_id").range(from, to);
    if (error) return fail(error.message);
    // Totals cover the whole month, not the page. Returned money is not a spend.
    const totals = new Map<string, number>();
    for (let at = 0; at < (count ?? 0); at += 1000) {
      const { data: all, error: e } = await ctx.admin.from("petty_cash_line_search").select("amount, head_name")
        .eq("line_status", "accepted").neq("slip_status", "cancelled").neq("line_kind", "return")
        .gte("slip_date", start).lt("slip_date", end).order("line_id").range(at, at + 999);
      if (e) return fail(e.message);
      for (const r of all ?? []) totals.set(r.head_name ?? "—", (totals.get(r.head_name ?? "—") ?? 0) + Number(r.amount));
      if ((all?.length ?? 0) < 1000) break;
    }
    return NextResponse.json({
      data: rows(data), total: count ?? 0,
      heads: [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([name, total]) => ({ name, total })),
    });
  }

  if (view === "box") {
    const { data, error, count } = await ctx.admin.from("petty_cash_line_search").select("slip_id", { count: "exact" })
      .eq("slip_kind", "box").gte("slip_date", start).lt("slip_date", end)
      .order("entry_at", { ascending: false }).order("slip_id").range(from, to);
    if (error) return fail(error.message);
    return NextResponse.json({ data: await loadSlipsByIds(ctx, (data ?? []).map((r) => r.slip_id as string)), total: count ?? 0 });
  }

  // ledger: what went in and out of the box in a month.
  const balanceBefore = (at: string) => ctx.admin.from("petty_cash_box_ledger").select("balance_after")
    .lt("created_at", at).order("seq", { ascending: false }).limit(1);
  const [list, opening, closing] = await Promise.all([
    ctx.admin.from("petty_cash_box_ledger").select("seq, amount, balance_after, description, created_at", { count: "exact" })
      .gte("created_at", startAt).lt("created_at", endAt).order("seq", { ascending: false }).range(from, to),
    balanceBefore(startAt),
    balanceBefore(endAt),
  ]);
  const error = list.error ?? opening.error ?? closing.error;
  if (error) return fail(error.message);
  return NextResponse.json({
    data: (list.data ?? []).map((e) => ({ ...e, amount: Number(e.amount), balance_after: Number(e.balance_after) })),
    total: list.count ?? 0,
    opening: Number(opening.data?.[0]?.balance_after ?? 0),
    closing: Number(closing.data?.[0]?.balance_after ?? 0),
  });
}
