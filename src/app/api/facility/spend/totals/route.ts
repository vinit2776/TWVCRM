import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { getApprovalThreshold } from "@/lib/procurement/approval-threshold";
import { isSpendSchemaMissing, spendState, type SpendBucket } from "@/lib/task-spend";
import { loadSpendPeople, loadSpendRows } from "@/lib/task-spend-server";
import { stuckItem, type StuckRequest } from "@/lib/task-spend-reminders";

// Money on tasks by centre and month, and everything that is stuck right now with who can move it.
// Read-only. The month follows the request's date (the day paid for a past payment), the same date
// the budgets use.
const ROLES = ["admin", "manager", "accounts", "office_admin"];
const IST_MS = 330 * 60 * 1000;

const monthOf = (iso: string) => new Date(Date.parse(iso) + IST_MS).toISOString().slice(0, 7);

type Totals = Record<"awaiting" | "approved" | "to_repay" | "paid", number> & { count: number; rejected: number };
const empty = (): Totals => ({ awaiting: 0, approved: 0, to_repay: 0, paid: 0, count: 0, rejected: 0 });
const column = (b: SpendBucket): keyof Totals | null =>
  b === "awaiting_approval" ? "awaiting" : b === "approved" ? "approved" : b === "to_repay" ? "to_repay" : b === "paid" ? "paid" : null;

export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !ROLES.includes(dbUser.role)) return NextResponse.json({ error: "Access denied" }, { status: 403 });

  const nowIst = new Date(Date.now() + IST_MS).toISOString().slice(0, 7);
  const asked = request.nextUrl.searchParams.get("month");
  const month = asked && /^\d{4}-\d{2}$/.test(asked) ? asked : nowIst;

  const admin = createAdminClient();
  const { rows, error } = await loadSpendRows(admin);
  if (isSpendSchemaMissing(error)) return NextResponse.json({ data: null, not_set_up: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const issueIds = [...new Set(rows.map((r) => r.facility_issue_id))];
  const [issues, people, threshold] = await Promise.all([
    issueIds.length
      ? admin.from("facility_issues").select("id, issue_number, title, resolved_at, location:locations(id, name)").in("id", issueIds)
      : Promise.resolve({ data: [] }),
    loadSpendPeople(admin, rows.flatMap((r) => [r.requested_by, r.spend_paid_staff_id, r.spend_verbal_approver_id].filter((v): v is string => !!v))),
    getApprovalThreshold(admin),
  ]);
  type Issue = { id: string; issue_number: string; title: string; resolved_at: string | null; location: { id: string; name: string } | { id: string; name: string }[] | null };
  const issueOf = (id: string) => ((issues.data ?? []) as unknown as Issue[]).find((i) => i.id === id);
  const locationOf = (id: string) => {
    const l = issueOf(id)?.location;
    const loc = Array.isArray(l) ? l[0] : l;
    return { id: loc?.id ?? "none", name: loc?.name ?? "No centre set" };
  };

  const now = new Date();
  const centres = new Map<string, { name: string; totals: Totals }>();
  const all = empty();
  const stuck = [];

  for (const row of rows) {
    const state = spendState(row, { people, threshold });
    if (state.bucket === "withdrawn") continue;
    const item = stuckItem(row as StuckRequest, { people, threshold, now, issueResolvedAt: issueOf(row.facility_issue_id)?.resolved_at ?? null });
    if (item) {
      const issue = issueOf(row.facility_issue_id);
      stuck.push({
        pr_id: row.id,
        pr_number: row.pr_number,
        issue_id: row.facility_issue_id,
        issue_number: issue?.issue_number ?? null,
        title: issue?.title ?? null,
        centre: locationOf(row.facility_issue_id).name,
        amount: Number(row.spend_claim_amount ?? row.total_estimated_amount),
        label: item.label,
        days: item.days,
        overdue: item.overdue,
        waiting_on: item.waitingOn,
        next_step: item.nextStep,
        contacts: item.recipients.map((r) => r.full_name),
      });
    }
    if (monthOf(row.created_at) !== month) continue;
    const loc = locationOf(row.facility_issue_id);
    const entry = centres.get(loc.id) ?? { name: loc.name, totals: empty() };
    centres.set(loc.id, entry);
    if (state.bucket === "sent_back") {
      entry.totals.rejected += 1;
      all.rejected += 1;
      continue;
    }
    const col = column(state.bucket);
    if (!col) continue;
    const amount = Number(row.spend_claim_amount ?? row.total_estimated_amount);
    entry.totals[col] += amount;
    entry.totals.count += 1;
    all[col] += amount;
    all.count += 1;
  }

  stuck.sort((a, b) => Number(b.overdue) - Number(a.overdue) || b.days - a.days);
  return NextResponse.json({
    data: {
      month,
      centres: [...centres.values()].sort((a, b) => a.name.localeCompare(b.name)),
      totals: all,
      stuck,
    },
  });
}
