// Task spend by centre for one month plus everything stuck right now. One loader for the Facility →
// Task Spend page and the daily digest, so the two cannot disagree. Read-only.

import type { SupabaseClient } from "@supabase/supabase-js";
import { getApprovalThreshold } from "@/lib/procurement/approval-threshold";
import { spendState, type SpendBucket } from "@/lib/task-spend";
import { loadSpendPeople, loadSpendRows } from "@/lib/task-spend-server";
import { stuckItem, type StuckRequest } from "@/lib/task-spend-reminders";

const IST_MS = 330 * 60 * 1000;
const monthOf = (iso: string) => new Date(Date.parse(iso) + IST_MS).toISOString().slice(0, 7);

export type SpendTotals = Record<"awaiting" | "approved" | "to_repay" | "paid", number> & { count: number; rejected: number };

export interface StuckSpend {
  pr_id: string;
  pr_number: string;
  issue_id: string;
  issue_number: string | null;
  title: string | null;
  centre: string;
  amount: number;
  label: string;
  days: number;
  overdue: boolean;
  waiting_on: string;
  next_step: string;
  contacts: string[];
}

export interface TaskSpendSummary {
  month: string;
  centres: { name: string; totals: SpendTotals }[];
  totals: SpendTotals;
  /** Distinct tasks with a counted spend in the month. */
  tasks: number;
  stuck: StuckSpend[];
}

const empty = (): SpendTotals => ({ awaiting: 0, approved: 0, to_repay: 0, paid: 0, count: 0, rejected: 0 });
const column = (b: SpendBucket) =>
  b === "awaiting_approval" ? "awaiting" : b === "approved" ? "approved" : b === "to_repay" ? "to_repay" : b === "paid" ? "paid" : null;

export async function loadTaskSpendSummary(
  admin: SupabaseClient,
  month: string,
  now = new Date()
): Promise<{ summary: TaskSpendSummary | null; error: { code?: string; message: string } | null }> {
  const { rows, error } = await loadSpendRows(admin);
  if (error) return { summary: null, error };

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

  const centres = new Map<string, { name: string; totals: SpendTotals }>();
  const all = empty();
  const tasks = new Set<string>();
  const stuck: StuckSpend[] = [];

  for (const row of rows) {
    const state = spendState(row, { people, threshold });
    if (state.bucket === "withdrawn") continue;
    const amount = Number(row.spend_claim_amount ?? row.total_estimated_amount);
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
        amount,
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
    entry.totals[col] += amount;
    entry.totals.count += 1;
    all[col] += amount;
    all.count += 1;
    tasks.add(row.facility_issue_id);
  }

  stuck.sort((a, b) => Number(b.overdue) - Number(a.overdue) || b.days - a.days);
  return {
    summary: {
      month,
      centres: [...centres.values()].sort((a, b) => a.name.localeCompare(b.name)),
      totals: all,
      tasks: tasks.size,
      stuck,
    },
    error: null,
  };
}
