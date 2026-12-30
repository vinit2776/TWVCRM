import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/server";
import { logIssueEvent } from "@/lib/facility";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { headlineRequest, spendState, type SpendBill, type SpendPettyEntry, pettyRemaining, type SpendBucket, type SpendPerson, type SpendRequest } from "@/lib/task-spend";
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

    // Petty cash expenses name the spend they pay. Fails harmlessly before migration 00807.
    const { data: petty, error: pettyError } = await client
      .from("petty_cash_entries")
      .select("id, entry_number, status, amount, rejection_note, withdrawn_at, created_at, task_spend_pr_id")
      .in("task_spend_pr_id", rows.map((r) => r.id));
    for (const row of rows) {
      row.petty = pettyError
        ? []
        : ((petty ?? []) as (SpendPettyEntry & { task_spend_pr_id: string })[])
            .filter((e) => e.task_spend_pr_id === row.id)
            .map((e) => ({ ...e, amount: Number(e.amount) }));
    }

    // Bills on cash slips that name the spend. Fails harmlessly before migration 00848.
    const { data: lines } = await client
      .from("petty_cash_slip_lines")
      .select("id, amount, status, review_note, created_at, task_spend_pr_id, slip:petty_cash_slips!petty_cash_slip_lines_slip_id_fkey(slip_number, status)")
      .in("task_spend_pr_id", rows.map((r) => r.id));
    for (const line of lines ?? []) {
      const row = rows.find((r) => r.id === line.task_spend_pr_id);
      const slip = (Array.isArray(line.slip) ? line.slip[0] : line.slip) as { slip_number: string; status: string } | null;
      if (slip?.status === "cancelled") continue;
      row?.petty?.push({
        id: line.id as string, entry_number: slip?.slip_number ?? "cash slip", amount: Number(line.amount),
        status: line.status === "accepted" ? "approved" : "pending_slip", slip: line.status as SpendPettyEntry["slip"],
        rejection_note: line.status === "sent_back" ? (line.review_note as string | null) : null, created_at: line.created_at as string,
      });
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
  /** decidedBy null with an actorLabel: decided by the system (the 14-day approval expiry). */
  decision: { approved: boolean; poRequired: boolean; reason: string | null; decidedBy: string | null; actorLabel?: string }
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
      ...(decision.actorLabel ? { actorLabel: decision.actorLabel } : {}),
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

/**
 * For petty cash expenses that pay a task spend: which spend, and whether the amount fits what was
 * approved, so the approver can confirm in one tap. Empty before migration 00807.
 */
export async function loadEntryTaskSpend(admin: SupabaseClient, entryIds: string[]) {
  const out: Record<string, { pr_number: string; issue_id: string; issue_number: string | null; approved_amount: number; covered: number; fits: boolean }> = {};
  if (!entryIds.length) return out;
  const { data: linked, error } = await admin.from("petty_cash_entries").select("id, task_spend_pr_id").in("id", entryIds).not("task_spend_pr_id", "is", null);
  if (error || !linked?.length) return out;
  const prIds = [...new Set(linked.map((l) => l.task_spend_pr_id as string))];
  const [{ data: prs }, { data: all }] = await Promise.all([
    admin.from("purchase_requests").select("id, pr_number, total_estimated_amount, facility_issue_id").in("id", prIds),
    admin.from("petty_cash_entries").select("task_spend_pr_id, amount, status, withdrawn_at").in("task_spend_pr_id", prIds),
  ]);
  const issueIds = [...new Set((prs ?? []).map((p) => p.facility_issue_id as string))];
  const { data: issues } = issueIds.length ? await admin.from("facility_issues").select("id, issue_number").in("id", issueIds) : { data: [] };
  for (const l of linked) {
    const pr = (prs ?? []).find((p) => p.id === l.task_spend_pr_id);
    if (!pr) continue;
    const covered = (all ?? [])
      .filter((e) => e.task_spend_pr_id === pr.id && e.status !== "rejected" && !e.withdrawn_at)
      .reduce((n, e) => n + Number(e.amount), 0);
    out[l.id as string] = {
      pr_number: pr.pr_number,
      issue_id: pr.facility_issue_id,
      issue_number: (issues ?? []).find((i) => i.id === pr.facility_issue_id)?.issue_number ?? null,
      approved_amount: Number(pr.total_estimated_amount),
      covered,
      fits: covered <= Number(pr.total_estimated_amount) + 0.005,
    };
  }
  return out;
}

const rupees = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;

/**
 * Why a petty cash expense cannot be tied to this task spend, or null when it can. The spend must be
 * approved with no PO and not already paid another way, and all live expenses together may not pass
 * the approved amount. `excludeEntryId` is the expense being resubmitted, so it is not counted twice.
 */
export async function pettySpendBlockReason(
  admin: SupabaseClient,
  prId: string,
  amount: number,
  excludeEntryId?: string
): Promise<{ reason: string | null; issueId: string | null }> {
  const { data: pr } = await admin.from("purchase_requests").select("*").eq("id", prId).maybeSingle();
  if (!pr || !pr.facility_issue_id) return { reason: "That is not a task spend", issueId: null };
  const { rows } = await loadSpendRows(admin, pr.facility_issue_id);
  const row = rows.find((r) => r.id === prId);
  if (!row) return { reason: "That is not a task spend", issueId: pr.facility_issue_id };
  const issueId = pr.facility_issue_id as string;
  if (row.status !== "approved" || row.spend_po_required !== false) {
    return { reason: "Only an approved task spend with no purchase order can be paid from petty cash", issueId };
  }
  if (row.spend_paid_on || (row.bills?.length ?? 0) > 0 || (row.po_numbers?.length ?? 0) > 0) {
    return { reason: "This spend is already being paid another way (a vendor bill, a staff claim or a past payment)", issueId };
  }
  const others = (row.petty ?? []).filter((e) => e.id !== excludeEntryId);
  const left = pettyRemaining(Number(row.total_estimated_amount), others);
  if (amount > left + 0.005) {
    return {
      reason: left > 0
        ? `Only ${rupees(left)} of the approved ${rupees(Number(row.total_estimated_amount))} is left. Ask the approver to approve the extra first`
        : `The approved ${rupees(Number(row.total_estimated_amount))} is already covered by petty cash expenses. Ask the approver to approve the extra first`,
      issueId,
    };
  }
  return { reason: null, issueId };
}
