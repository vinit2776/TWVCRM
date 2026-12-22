import type { SupabaseClient } from "@supabase/supabase-js";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { sendPushToUsers } from "@/lib/push";
import { balanceDue, paymentCredit } from "@/lib/settlement";
import { fetchUnbilledCharges } from "@/lib/usage-billing";
import { logAudit } from "@/lib/audit";
import {
  computeSettlement, CUSTOMER_LIVE_CONTRACT_STATUSES, DEPOSIT_HOLDING_STATUSES, isEarlyExit, istDateOf, releasableDeposit, shouldOpenExitOnEnd, type Settlement,
} from "@/lib/contract-exit";
import { contractDepositRequirement } from "@/lib/deposit-requirement";
import { EXIT_DAMAGE_GST_PERCENT, refundBlockers } from "@/lib/exit-guide";
import { renewalChainContractIds } from "@/lib/renewal-chain";

/**
 * Server-side loaders for the exit workflow. Reads use the admin client; every
 * caller has already checked the user's role.
 */

export interface ExitRow {
  id: string;
  contract_id: string;
  status: "in_notice" | "completed" | "cancelled";
  notice_received_on: string;
  last_day: string;
  reason: string;
  is_early_exit: boolean;
  started_by: string | null;
  started_at: string;
  inspection_done_at: string | null;
  inspection_done_by: string | null;
  completed_at: string | null;
  completed_by: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  started_by_name?: string | null;
  completed_by_name?: string | null;
  inspection_done_by_name?: string | null;
  // The six-step process (00825). Undefined before that migration runs.
  sales_cleared_at?: string | null;
  sales_cleared_by?: string | null;
  sales_clearance_note?: string | null;
  claims_submitted_at?: string | null;
  claims_submitted_by?: string | null;
  claims_returned_at?: string | null;
  claims_returned_by?: string | null;
  claims_return_reason?: string | null;
  claims_approved_at?: string | null;
  claims_approved_by?: string | null;
  customer_informed_on?: string | null;
  customer_informed_how?: string | null;
  customer_response?: string | null;
  customer_informed_by?: string | null;
  damage_invoice_id?: string | null;
}

/** Where the exit stands in the six steps, worked out once for every screen. */
export interface ExitProcess {
  salesCleared: boolean;
  claimsSubmitted: boolean;
  claimsReturned: boolean;
  claimsApproved: boolean;
  /** Listed claims before GST (approved amounts once approved). */
  claimsTotal: number;
  /** Approved claims before GST; 0 until approved. */
  approvedClaimsTotal: number;
  customerInformed: boolean;
  damageInvoiceRaised: boolean;
  damageInvoiceNumber: string | null;
  /** Display names of who signed each step off. */
  names: Record<string, string | null>;
}

export interface ExitChargeRow {
  id: string;
  exit_id: string;
  charge_type: string;
  description: string;
  amount: number;
  added_by: string | null;
  added_by_name?: string | null;
  added_at: string;
  updated_at: string | null;
  edited_after_add: boolean;
  /** What the manager approved (0 = waived). Null until approved. */
  approved_amount?: number | null;
  approval_note?: string | null;
}

export interface UnpaidInvoice {
  id: string;
  reference: string | null;
  balance_due: number;
  contract_id: string;
  /** Deposit already asked to be used against this invoice, awaiting approval. */
  deposit_pending: number;
  due_date: string | null;
  /** An ad-hoc invoice (proforma_invoices) on the customer, not on a contract. */
  adhoc: boolean;
}

export interface ExitView {
  exit: ExitRow;
  charges: ExitChargeRow[];
  unpaidInvoices: UnpaidInvoice[];
  /** What this exit may settle (pool, less other contracts' needs, capped at this contract's own deposit). */
  depositAvailable: number;
  /** The customer's whole pooled balance. */
  depositPool: number;
  /** Held back for the customer's other contracts. */
  reservedForOthers: number;
  /** The contracts it is held back for. */
  reservedContracts: string[];
  depositCollected: number;
  /** Ex-GST total of billable (not held) unbilled usage. */
  unbilledUsage: number;
  settlement: Settlement;
  process: ExitProcess;
}

/** The live (in_notice or completed) exit for a contract, if any. */
export async function getLiveExit(admin: SupabaseClient, contractId: string): Promise<ExitRow | null> {
  const { data } = await admin
    .from("contract_exits")
    .select("*, started_user:users!contract_exits_started_by_fkey(full_name), completed_user:users!contract_exits_completed_by_fkey(full_name), inspection_user:users!contract_exits_inspection_done_by_fkey(full_name)")
    .eq("contract_id", contractId)
    .in("status", ["in_notice", "completed"])
    .maybeSingle();
  if (!data) return null;
  const r = data as Record<string, unknown> & {
    started_user?: { full_name: string | null } | null;
    completed_user?: { full_name: string | null } | null;
    inspection_user?: { full_name: string | null } | null;
  };
  const { started_user, completed_user, inspection_user, ...rest } = r;
  return {
    ...(rest as unknown as ExitRow),
    started_by_name: started_user?.full_name ?? null,
    completed_by_name: completed_user?.full_name ?? null,
    inspection_done_by_name: inspection_user?.full_name ?? null,
  };
}

export async function loadExitView(admin: SupabaseClient, contractId: string): Promise<ExitView | null> {
  const exit = await getLiveExit(admin, contractId);
  if (!exit) return null;

  const { data: thisContract } = await admin.from("contracts").select("lead_id").eq("id", contractId).single();
  const { data: others } = thisContract
    ? await admin.from("contracts")
        .select("contract_number, status, security_deposit_amount, security_deposit_months, subtotal, total_amount")
        .eq("lead_id", thisContract.lead_id)
        .in("status", [...DEPOSIT_HOLDING_STATUSES]).neq("id", contractId)
    : { data: [] };

  const chain = await renewalChainContractIds(admin, contractId);
  const leadId = (thisContract?.lead_id as string | null) ?? null;
  const adhoc = await loadAdhocInvoiceOwners(admin, leadId, chain);

  const [chargesRes, balanceRes, statementsRes, adhocStatementsRes, unbilled] = await Promise.all([
    admin
      .from("contract_exit_charges")
      .select("*, added_user:users!contract_exit_charges_added_by_fkey(full_name)")
      .eq("exit_id", exit.id)
      .order("added_at", { ascending: true }),
    admin.rpc("get_deposit_available_balance", { p_contract_id: contractId }),
    admin
      .from("billing_statements")
      .select("id, contract_id, statement_number, gst_invoice_number, total_amount, due_date")
      // Earlier terms of a renewed contract too: their invoices are this customer's dues on exit.
      .in("contract_id", chain)
      .in("status", ["finalized", "exported"])
      .in("payment_status", ["unpaid", "partially_paid"])
      .is("voided_at", null)
      .order("due_date", { ascending: true, nullsFirst: false }),
    // The customer's ad-hoc invoices (damage, extra services…) are dues on exit
    // too: the deposit pool is per customer, so they must be settled or paid
    // from the deposit before any of it is refunded.
    adhoc.invoiceIds.length > 0
      ? admin
          .from("billing_statements")
          .select("id, contract_id, invoice_id, statement_number, gst_invoice_number, total_amount, due_date")
          .in("invoice_id", adhoc.invoiceIds)
          .is("contract_id", null)
          .in("status", ["finalized", "exported"])
          .in("payment_status", ["unpaid", "partially_paid"])
          .is("voided_at", null)
      : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
    fetchUnbilledCharges(admin, contractId).catch((err) => {
      console.error("[contract-exit] unbilled usage failed", err);
      return [];
    }),
  ]);

  const charges = ((chargesRes.data ?? []) as Array<Record<string, unknown> & { added_user?: { full_name: string | null } | null }>).map((c) => {
    const { added_user, ...rest } = c;
    return {
      ...(rest as unknown as ExitChargeRow),
      amount: Number(c.amount),
      approved_amount: c.approved_amount == null ? null : Number(c.approved_amount),
      added_by_name: added_user?.full_name ?? null,
    };
  });

  type StatementRow = { id: string; contract_id: string | null; invoice_id?: string | null; statement_number: string | null; gst_invoice_number: string | null; total_amount: number; due_date: string | null };
  const seen = new Set<string>();
  const statements = [
    ...((statementsRes.data ?? []) as StatementRow[]).map((s) => ({ ...s, adhoc: false, owner: s.contract_id as string })),
    ...((adhocStatementsRes.data ?? []) as unknown as StatementRow[]).map((s) => ({
      ...s,
      adhoc: true,
      // The contract a deposit adjustment is filed under (resolve_statement_deposit_contract, 00820).
      owner: adhoc.contractFor.get(s.invoice_id ?? "") ?? adhoc.fallbackContractId ?? contractId,
    })),
  ].filter((s) => (seen.has(s.id) ? false : (seen.add(s.id), true)));
  const ids = statements.map((s) => s.id as string);
  const paid = new Map<string, number>();
  if (ids.length > 0) {
    const { data: payments } = await admin
      .from("billing_payments")
      .select("billing_statement_id, amount, tds_amount")
      .in("billing_statement_id", ids);
    for (const p of payments ?? []) {
      const row = p as { billing_statement_id: string; amount: number; tds_amount: number | null };
      paid.set(row.billing_statement_id, (paid.get(row.billing_statement_id) ?? 0) + paymentCredit(row));
    }
  }
  const pendingAdjustments = new Map<string, number>();
  if (ids.length > 0) {
    const { data: adjustments } = await admin
      .from("deposit_adjustments")
      .select("billing_statement_id, amount")
      .in("billing_statement_id", ids)
      .eq("status", "pending_approval");
    for (const a of adjustments ?? []) {
      const key = a.billing_statement_id as string;
      pendingAdjustments.set(key, (pendingAdjustments.get(key) ?? 0) + Number(a.amount));
    }
  }
  const unpaidInvoices: UnpaidInvoice[] = statements.map((s) => ({
    deposit_pending: pendingAdjustments.get(s.id as string) ?? 0,
    id: s.id as string,
    contract_id: s.owner,
    adhoc: s.adhoc,
    reference: (s.gst_invoice_number as string | null) ?? (s.statement_number as string | null) ?? null,
    balance_due: balanceDue(s.total_amount as number, paid.get(s.id as string) ?? 0),
    due_date: (s.due_date as string | null) ?? null,
  })).filter((i) => i.balance_due > 0);

  const bal = (balanceRes.data as Array<{ available: number; deposit_collected: number }> | null)?.[0];
  const depositPool = Number(bal?.available ?? 0);
  const holding = (others ?? []).filter((c) => contractDepositRequirement(c) > 0);
  const reservedForOthers = holding.reduce((n, c) => n + contractDepositRequirement(c), 0);
  const reservedContracts = holding.map((c) => c.contract_number as string);
  const depositAvailable = releasableDeposit(depositPool, reservedForOthers);
  const unbilledUsage = Math.round(unbilled.filter((u) => !u.held).reduce((n, u) => n + u.amount, 0) * 100) / 100;

  const process = await loadExitProcess(admin, exit, charges);
  // Once invoiced, the claims are an unpaid invoice like any other, so they
  // aren't counted twice. Before that, show what they'll cost with GST.
  const claimsWithGst = process.damageInvoiceRaised
    ? 0
    : Math.round(process.claimsTotal * (1 + EXIT_DAMAGE_GST_PERCENT / 100) * 100) / 100;

  const settlement = computeSettlement({
    depositAvailable,
    charges: claimsWithGst,
    unpaidInvoices: unpaidInvoices.reduce((n, i) => n + i.balance_due, 0),
    unbilledUsage,
  });

  return {
    exit, charges, unpaidInvoices, depositAvailable, depositPool, reservedForOthers, reservedContracts,
    depositCollected: Number(bal?.deposit_collected ?? 0),
    unbilledUsage, settlement, process,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Each step's sign-off, plus the names of who gave it (looked up apart, so a missing column can't break the exit). */
async function loadExitProcess(admin: SupabaseClient, exit: ExitRow, charges: ExitChargeRow[]): Promise<ExitProcess> {
  const claimsApproved = !!exit.claims_approved_at;
  const claimsTotal = round2(charges.reduce((n, c) => n + (claimsApproved ? Number(c.approved_amount ?? c.amount) : c.amount), 0));
  const userIds = [exit.sales_cleared_by, exit.claims_submitted_by, exit.claims_returned_by, exit.claims_approved_by, exit.customer_informed_by]
    .filter((v): v is string => !!v);
  const [usersRes, invoiceRes] = await Promise.all([
    userIds.length > 0 ? admin.from("users").select("id, full_name").in("id", userIds) : Promise.resolve({ data: [] }),
    exit.damage_invoice_id
      ? admin.from("proforma_invoices").select("invoice_number").eq("id", exit.damage_invoice_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const nameOf = new Map(((usersRes.data ?? []) as Array<{ id: string; full_name: string | null }>).map((u) => [u.id, u.full_name]));
  const name = (id: string | null | undefined) => (id ? nameOf.get(id) ?? null : null);
  return {
    salesCleared: !!exit.sales_cleared_at,
    claimsSubmitted: !!exit.claims_submitted_at,
    claimsReturned: !!exit.claims_returned_at && !exit.claims_submitted_at,
    claimsApproved,
    claimsTotal,
    approvedClaimsTotal: claimsApproved ? claimsTotal : 0,
    customerInformed: !!exit.customer_informed_on,
    damageInvoiceRaised: !!exit.damage_invoice_id,
    damageInvoiceNumber: ((invoiceRes.data as { invoice_number?: string } | null)?.invoice_number) ?? null,
    names: {
      sales: name(exit.sales_cleared_by),
      submitted: name(exit.claims_submitted_by),
      returned: name(exit.claims_returned_by),
      approved: name(exit.claims_approved_by),
      informed: name(exit.customer_informed_by),
    },
  };
}

/**
 * The customer's ad-hoc invoices: raised on the customer (lead), or attributed
 * to a contract in this renewal chain. Returns each invoice's contract for
 * filing a deposit adjustment, and the customer's latest contract as the
 * fallback, the same order resolve_statement_deposit_contract uses.
 */
async function loadAdhocInvoiceOwners(admin: SupabaseClient, leadId: string | null, chain: string[]) {
  const filters = [
    ...(leadId ? [`lead_id.eq.${leadId}`] : []),
    ...(chain.length > 0 ? [`contract_id.in.(${chain.join(",")})`] : []),
  ];
  if (filters.length === 0) return { invoiceIds: [] as string[], contractFor: new Map<string, string>(), fallbackContractId: null };
  const [{ data: invoices }, { data: latest }] = await Promise.all([
    admin.from("proforma_invoices").select("id, contract_id").or(filters.join(",")),
    leadId
      ? admin.from("contracts").select("id").eq("lead_id", leadId).order("created_at", { ascending: false }).limit(1).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const contractFor = new Map<string, string>();
  for (const i of invoices ?? []) if (i.contract_id) contractFor.set(i.id as string, i.contract_id as string);
  return {
    invoiceIds: (invoices ?? []).map((i) => i.id as string),
    contractFor,
    fallbackContractId: ((latest as { id: string } | null)?.id ?? null) as string | null,
  };
}

/** Tell every active CRM user (in-app and push). Internal only; never reaches a customer. */
export async function notifyAllUsers(
  admin: SupabaseClient,
  n: { title: string; body: string; url: string; contractId: string }
): Promise<void> {
  const { data } = await admin.from("users").select("id").eq("is_active", true);
  const ids = (data ?? []).map((u) => u.id as string);
  if (ids.length === 0) return;
  await createNotificationsForUsers(ids, {
    type: "contract_exit",
    title: n.title,
    body: n.body,
    url: n.url,
    entityType: "contract",
    entityId: n.contractId,
  });
  await sendPushToUsers(ids, { title: n.title, body: n.body, url: n.url, tag: `exit-${n.contractId}` }).catch((err) =>
    console.error("[contract-exit] push failed:", err)
  );
}

/** Tell active users in these roles about an exit (in-app and push). Internal only. */
export async function notifyExitRoles(
  admin: SupabaseClient,
  roles: readonly string[],
  n: { title: string; body: string; url: string; contractId: string },
  /** Users already told personally, so they don't get the same news twice. */
  exclude: readonly (string | null | undefined)[] = []
): Promise<void> {
  const { data } = await admin.from("users").select("id").eq("is_active", true).in("role", [...roles]);
  const ids = (data ?? []).map((u) => u.id as string).filter((uid) => !exclude.includes(uid));
  if (ids.length === 0) return;
  await createNotificationsForUsers(ids, {
    type: "contract_exit", title: n.title, body: n.body, url: n.url, entityType: "contract", entityId: n.contractId,
  });
  await sendPushToUsers(ids, { title: n.title, body: n.body, url: n.url, tag: `exit-${n.contractId}` }).catch((err) =>
    console.error("[contract-exit] push failed:", err)
  );
}

/** Who is told when the CRM opens an exit for an ended contract. */
export const EXIT_OPENED_NOTIFY_ROLES = ["admin", "manager", "sales_rep", "floor_manager", "accounts"] as const;

/**
 * A contract has ended without an exit (terminated directly, or expired by the
 * nightly job). Open one, already completed, so its deposit goes through the
 * exit steps instead of being forgotten. Skipped when there's no deposit left or
 * the customer has another live contract keeping it pooled. Never throws.
 */
export async function openExitForEndedContract(
  admin: SupabaseClient,
  p: { contractId: string; actorId: string | null }
): Promise<"opened" | "skipped"> {
  try {
    const { data: c } = await admin
      .from("contracts")
      .select("id, contract_number, status, lead_id, end_date, terminated_at, terminated_by, termination_reason, lead:leads!contracts_lead_id_fkey(first_name, last_name, company)")
      .eq("id", p.contractId)
      .single();
    if (!c || !["terminated", "expired"].includes(c.status as string)) return "skipped";

    const [live, others, balance] = await Promise.all([
      getLiveExit(admin, p.contractId),
      admin.from("contracts").select("id", { count: "exact", head: true })
        .eq("lead_id", c.lead_id).neq("id", p.contractId).in("status", [...CUSTOMER_LIVE_CONTRACT_STATUSES]),
      admin.rpc("get_deposit_available_balance", { p_contract_id: p.contractId }),
    ]);
    const available = Number((balance.data as Array<{ available: number }> | null)?.[0]?.available ?? 0);
    if (!shouldOpenExitOnEnd({ hasLiveExit: !!live, otherLiveContracts: others.count ?? 0, depositAvailable: available })) return "skipped";

    const expired = c.status === "expired";
    const endedOn = expired && c.end_date
      ? String(c.end_date).slice(0, 10)
      : istDateOf(new Date((c.terminated_at as string | null) ?? Date.now()));
    const completedAt = expired ? new Date().toISOString() : ((c.terminated_at as string | null) ?? new Date().toISOString());
    const reason = expired ? "Contract expired" : ((c.termination_reason as string | null)?.trim() || "Contract terminated");

    const { error } = await admin.from("contract_exits").insert({
      contract_id: p.contractId,
      notice_received_on: endedOn,
      last_day: endedOn,
      reason,
      is_early_exit: isEarlyExit(endedOn, (c.end_date as string | null) ?? null),
      started_by: p.actorId,
      status: "completed",
      completed_at: completedAt,
      completed_by: expired ? null : ((c.terminated_by as string | null) ?? p.actorId),
    });
    // 23505: another request opened it first.
    if (error) {
      if (error.code !== "23505") console.error("[contract-exit] auto-open failed:", error.message);
      return "skipped";
    }

    logAudit(admin, {
      entityType: "contract", entityId: p.contractId, action: "exit_started", performedBy: p.actorId,
      changes: { opened_automatically: { old: null, new: expired ? "expired" : "terminated" }, last_day: { old: null, new: endedOn } },
    });

    const lead = c.lead as unknown as { first_name: string | null; last_name: string | null; company: string | null } | null;
    const customer = lead?.company || `${lead?.first_name ?? ""} ${lead?.last_name ?? ""}`.trim() || "Customer";
    await notifyExitRoles(admin, EXIT_OPENED_NOTIFY_ROLES, {
      title: `Deposit to return: ${customer} (${c.contract_number})`,
      body: `Contract ${expired ? "expired" : "terminated"} · ₹${Math.round(available).toLocaleString("en-IN")} deposit held · the exit is open, follow its steps`,
      url: `/contracts/${p.contractId}/exit`,
      contractId: p.contractId,
    });
    return "opened";
  } catch (err) {
    console.error("[contract-exit] auto-open failed:", err);
    return "skipped";
  }
}

/**
 * Called after a live contract has been terminated. If it has an open exit,
 * mark that exit completed and tell the team. Returns false when there was no
 * exit in notice; the caller then opens one with openExitForEndedContract.
 */
export async function completeExitOnTerminate(
  admin: SupabaseClient,
  p: { contractId: string; contractNumber: string | null; actorId: string | null; customer: string }
): Promise<boolean> {
  const { data: updated } = await admin
    .from("contract_exits")
    .update({ status: "completed", completed_at: new Date().toISOString(), completed_by: p.actorId, updated_at: new Date().toISOString() })
    .eq("contract_id", p.contractId)
    .eq("status", "in_notice")
    .select("id");
  if (!updated || updated.length === 0) return false;
  await notifyAllUsers(admin, {
    title: `Exit completed: ${p.customer}${p.contractNumber ? ` (${p.contractNumber})` : ""}`,
    body: "Access removed and seats released.",
    url: `/contracts/${p.contractId}/exit`,
    contractId: p.contractId,
  });
  return true;
}

/** Why this exit's refund can't be sent yet, from its loaded view. */
export function refundBlockersFor(view: ExitView, hasLiveSettlement: boolean): string[] {
  const p = view.process;
  return refundBlockers({
    exitStatus: view.exit.status,
    salesCleared: p.salesCleared,
    claimsSubmitted: p.claimsSubmitted,
    claimsReturned: p.claimsReturned,
    claimsApproved: p.claimsApproved,
    approvedClaimsTotal: p.approvedClaimsTotal,
    customerInformed: p.customerInformed,
    damageInvoiceRaised: p.damageInvoiceRaised,
    unpaidInvoices: view.settlement.unpaidInvoices,
    unbilledUsage: view.settlement.unbilledUsage,
    hasLiveSettlement,
  });
}
