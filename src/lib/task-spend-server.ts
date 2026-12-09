import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/server";
import { logIssueEvent } from "@/lib/facility";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { headlineRequest, spendState, type SpendBill, type SpendBucket, type SpendPerson, type SpendRequest } from "@/lib/task-spend";
import { DEAD_BILL_STATUSES_FILTER } from "@/lib/constants";

export interface SpendRow extends SpendRequest {
  department: string;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  notes: string | null;
  rejection_reason: string | null;
  facility_issue_id: string;
  company_id: string;
  spend_vendor_id: string | null;
  spend_vendor_name: string | null;
  spend_po_suggested: boolean;
  spend_after_work: boolean;
  spend_paid_mode?: string | null;
  spend_paid_reference?: string | null;
  spend_existing_ref?: string | null;
  spend_recorded_at?: string | null;
  spend_bill_path?: string | null;
  spend_bill_name?: string | null;
  spend_repaid_mode?: string | null;
  spend_repaid_reference?: string | null;
}

/** People who can appear in "waiting on". Pass an admin client: phones are not readable by every role. */
export async function loadSpendPeople(admin: SupabaseClient, extraIds: string[] = []): Promise<SpendPerson[]> {
  const filter = ["role.in.(admin,manager,office_admin,accounts)"];
  if (extraIds.length) filter.push(`id.in.(${[...new Set(extraIds)].join(",")})`);
  const { data, error } = await admin
    .from("users")
    .select("id, full_name, role, phone")
    .eq("is_active", true)
    .or(filter.join(","));
  if (error) throw error;
  return (data ?? []) as SpendPerson[];
}

export async function loadSpendRows(
  client: SupabaseClient,
  issueId?: string
): Promise<{ rows: SpendRow[]; error: { code?: string; message: string } | null }> {
  let query = client.from("purchase_requests").select("*").order("created_at", { ascending: false });
  query = issueId ? query.eq("facility_issue_id", issueId) : query.not("facility_issue_id", "is", null).limit(1000);
  const { data, error } = await query;
  if (error) return { rows: [], error };
  const rows = (data ?? []) as unknown as SpendRow[];

  if (rows.length) {
    const { data: orders } = await client
      .from("purchase_orders")
      .select("id, pr_id, po_number, status")
      .in("pr_id", rows.map((r) => r.id))
      .neq("status", "cancelled");
    for (const row of rows) {
      row.po_numbers = (orders ?? []).filter((o) => o.pr_id === row.id).map((o) => o.po_number as string);
    }

    // Bills reach a spend through its PO, or name it directly when the approver chose no PO.
    const billCols = "id, bill_number, po_id, task_spend_pr_id, approval_status, payment_status, total_amount, amount_paid, created_at, approved_at, payment_batch_date";
    const poIds = (orders ?? []).map((o) => o.id as string);
    const [byPo, direct] = await Promise.all([
      poIds.length
        ? client.from("vendor_bills").select(billCols).in("po_id", poIds).not("approval_status", "in", DEAD_BILL_STATUSES_FILTER)
        : Promise.resolve({ data: [] as unknown[], error: null }),
      // Fails harmlessly before migration 00799: the spend then simply has no direct bills.
      client.from("vendor_bills").select(billCols).in("task_spend_pr_id", rows.map((r) => r.id)).not("approval_status", "in", DEAD_BILL_STATUSES_FILTER),
    ]);
    type BillRow = SpendBill & { po_id: string | null; task_spend_pr_id?: string | null };
    const found = [...((byPo.data ?? []) as BillRow[]), ...((direct.error ? [] : direct.data ?? []) as BillRow[])];
    for (const row of rows) {
      const myPos = new Set((orders ?? []).filter((o) => o.pr_id === row.id).map((o) => o.id as string));
      const mine = found.filter((b) => b.task_spend_pr_id === row.id || (b.po_id && myPos.has(b.po_id)));
      row.bills = [...new Map(mine.map((b) => [b.id, b])).values()].map((b) => ({
        id: b.id,
        bill_number: b.bill_number,
        approval_status: b.approval_status,
        payment_status: b.payment_status,
        total_amount: Number(b.total_amount),
        amount_paid: Number(b.amount_paid ?? 0),
        created_at: b.created_at ?? null,
        approved_at: b.approved_at ?? null,
        payment_batch_date: b.payment_batch_date ?? null,
      }));
    }
  }
  return { rows, error: null };
}

/** One line per ticket for the task list and the approval surfaces. */
export function summariseByIssue(
  rows: SpendRow[],
  ctx: { people: SpendPerson[]; threshold: number; viewerId: string }
) {
  const byIssue = new Map<string, SpendRow[]>();
  for (const row of rows) byIssue.set(row.facility_issue_id, [...(byIssue.get(row.facility_issue_id) ?? []), row]);

  const out: Record<string, ReturnType<typeof spendState> & { pr_id: string; pr_number: string; amount: number; extra: number; buckets: SpendBucket[] }> = {};
  for (const [issueId, list] of byIssue) {
    const head = headlineRequest(list, (r) => spendState(r, ctx).waitingOnViewer);
    if (!head) continue;
    out[issueId] = {
      ...spendState(head, ctx),
      pr_id: head.id,
      pr_number: head.pr_number,
      amount: Number(head.total_estimated_amount),
      extra: list.filter((r) => r.status !== "cancelled").length - 1,
      // Filters match any request on the ticket, not only the headline one.
      buckets: [...new Set(list.filter((r) => r.status !== "cancelled").map((r) => spendState(r, ctx).bucket))],
    };
  }
  return out;
}

/** Puts an approval or rejection on the ticket's timeline and tells the requester. Never throws. */
export async function recordSpendDecision(
  pr: { facility_issue_id: string; requested_by: string; pr_number: string; total_estimated_amount: number },
  decision: { approved: boolean; poRequired: boolean; reason: string | null; decidedBy: string }
) {
  try {
    const admin = createAdminClient();
    const amount = `₹${Number(pr.total_estimated_amount).toLocaleString("en-IN")}`;
    const message = decision.approved
      ? `Approved ${amount} (${pr.pr_number}), ${decision.poRequired ? "purchase order to be issued" : "no purchase order"}`
      : `Rejected ${amount} (${pr.pr_number}): ${decision.reason}`;
    await logIssueEvent(admin, {
      issueId: pr.facility_issue_id,
      eventType: decision.approved ? "spend_approved" : "spend_rejected",
      actorId: decision.decidedBy,
      message,
    });
    await createNotificationsForUsers([pr.requested_by], {
      type: decision.approved ? "task_spend_approved" : "task_spend_rejected",
      title: decision.approved ? `${amount} approved` : `${amount} rejected`,
      body: message,
      entityType: "facility_issue",
      entityId: pr.facility_issue_id,
      url: `/facility/issues/${pr.facility_issue_id}?focus=spend`,
    });
  } catch (err) {
    console.error("[task-spend] recording decision failed:", err instanceof Error ? err.message : "unknown");
  }
}

/**
 * True for a record of money already paid. These are never ordered or approved
 * through the normal route. Reads every column so it is safe before the migration.
 */
export async function isPaidEarlierRequest(client: SupabaseClient, prId: string): Promise<boolean> {
  const { data } = await client.from("purchase_requests").select("*").eq("id", prId).maybeSingle();
  return !!data?.spend_paid_on;
}
