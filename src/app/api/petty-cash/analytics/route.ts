import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { z } from "zod";
import { aggregatePettyCash, entriesToCsv, personKey } from "@/lib/petty-cash-analytics";
import { loadSpend } from "@/lib/petty-cash-spend-server";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const querySchema = z.object({
  date_from: day.optional(),
  date_to: day.optional(),
  person: z.string().max(200).optional(),
  head: z.string().max(200).optional(),
  format: z.enum(["json", "csv"]).optional(),
});

/**
 * GET /api/petty-cash/analytics?date_from&date_to&person&head[&format=csv]
 * Aggregates every accepted spend matching the filters, by the day the money was given.
 * admin/manager/accounts see everyone; anyone else sees only their own spend.
 */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase
    .from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  // Filter values are names, which may hold "&"; the page sends them encoded once more.
  const parsed = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const f = parsed.data;

  const canViewAll = ["admin", "manager", "accounts"].includes(dbUser.role);
  const admin = createAdminClient();
  const period = await loadSpend(admin, {
    from: f.date_from, to: f.date_to, by: "given", personId: canViewAll ? undefined : dbUser.id,
  });
  const rows = period.filter((r) =>
    (!f.head || r.head === f.head) && (!canViewAll || !f.person || personKey(r) === f.person));

  if (f.format === "csv") {
    return new NextResponse(entriesToCsv(rows), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="petty-cash-${f.date_from ?? "all"}-to-${f.date_to ?? "now"}.csv"`,
      },
    });
  }

  // Filter choices are what was spent in the period. Cash figures are for management only.
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const people = canViewAll
    ? [...new Map(period.map((r) => [personKey(r), r.person])).entries()].map(([id, name]) => ({ id, name })).sort(byName)
    : [];
  const heads = [...new Set(period.flatMap((r) => (r.head ? [r.head] : [])))].map((name) => ({ id: name, name })).sort(byName);

  let cash: { inBox: number; unaccounted: number } | null = null;
  if (canViewAll) {
    const [box, open] = await Promise.all([
      admin.from("petty_cash_box_ledger").select("balance_after").order("seq", { ascending: false }).limit(1),
      admin.from("petty_cash_slips").select("amount, lines:petty_cash_slip_lines(amount, status)")
        .eq("kind", "cash").in("status", ["with_person", "sent"]),
    ]);
    const error = box.error ?? open.error;
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    cash = {
      inBox: Number(box.data?.[0]?.balance_after ?? 0),
      unaccounted: (open.data ?? []).reduce((total, s) => {
        const accepted = (s.lines ?? []).filter((l) => l.status === "accepted").reduce((t, l) => t + Number(l.amount), 0);
        return total + Math.max(0, Number(s.amount) - accepted);
      }, 0),
    };
  }

  return NextResponse.json({
    data: aggregatePettyCash(rows),
    options: { people, heads },
    cash,
    scope: canViewAll ? "all" : "own",
  });
}
