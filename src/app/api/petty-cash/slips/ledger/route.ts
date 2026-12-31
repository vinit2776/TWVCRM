import { NextRequest, NextResponse } from "next/server";
import { canHandleCash, todayIST } from "@/lib/petty-cash-slips";
import { ledgerPeople, personKey } from "@/lib/petty-cash-ledger";
import { loadSlipsByIds, slipContext, type SlipContext } from "@/lib/petty-cash-slips-server";

/** Every slip that can appear in a cash book, finished ones included. */
async function bookSlipIds(ctx: SlipContext, filter: { column: "person_id" | "person_name"; value: string } | null) {
  const ids: string[] = [];
  for (let from = 0; ; from += 1000) {
    let q = ctx.admin.from("petty_cash_slips").select("id").neq("kind", "box").not("status", "in", "(cancelled,rejected)");
    if (filter) q = q.eq(filter.column, filter.value);
    if (filter?.column === "person_name") q = q.is("person_id", null);
    const { data, error } = await q.order("id").range(from, from + 999);
    if (error) throw new Error(error.message);
    ids.push(...(data ?? []).map((r) => r.id as string));
    if ((data?.length ?? 0) < 1000) return ids;
  }
}

/**
 * GET /api/petty-cash/slips/ledger            your own cash book
 * GET …/ledger?person=<key>                   one person's book (accounts/admin)
 * GET …/ledger?scope=people                   everyone's totals (accounts/admin)
 */
export async function GET(request: NextRequest) {
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  const query = new URL(request.url).searchParams;
  const people = query.get("scope") === "people";
  const person = query.get("person") || ctx.user.id;
  if ((people || person !== ctx.user.id) && !canHandleCash(ctx.user.role)) {
    return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  }

  if (people) {
    const slips = await loadSlipsByIds(ctx, await bookSlipIds(ctx, null));
    return NextResponse.json({ people: ledgerPeople(slips) });
  }

  const byName = person.startsWith("name:");
  const slips = await loadSlipsByIds(ctx, await bookSlipIds(ctx, byName
    ? { column: "person_name", value: person.slice(5) }
    : { column: "person_id", value: person }));
  return NextResponse.json({ viewer: ctx.user, today: todayIST(), slips: slips.filter((s) => personKey(s) === person) });
}
