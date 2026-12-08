import { DEAD_BILL_STATUSES_FILTER } from "@/lib/constants";
import { SupabaseClient } from "@supabase/supabase-js";
import { evaluateAutoApproval, type RecentBillLike, type RecurringBillRuleLike } from "./recurring-bill-rules";
import { computeBatchDate, toISODateString } from "@/lib/payment-batch";
import { generateSignedApprovalCode } from "@/lib/procurement/approval-code";
import { logAudit } from "@/lib/audit";
import { checkAccountOnInvoice, HELD_NOTE_PREFIX, pickRule, type BillingAccountLike } from "./billing-accounts";
import { loadBillingAccounts } from "./billing-accounts-server";
import type { PaymentBatchType } from "@/types";

interface RecurringRuleRow extends RecurringBillRuleLike {
  id: string;
  default_batch_type: PaymentBatchType;
  account_id?: string | null;
  status: string;
}

export interface AutoApproveOutcome {
  autoApproved: boolean;
  note?: string;
}

const DUPLICATE_LOOKBACK_DAYS = 90;

/**
 * Called right after a bill is created (still approval_status="pending").
 * If a rule applies (the bill's account, or the whole vendor when it has no accounts),
 * runs the guardrails and — if they all pass — flips the bill straight to approved,
 * matching what a human approver would otherwise have to do by hand every cycle.
 * `note` on a held bill says why, for the uploader and the approver.
 */
export async function tryAutoApproveBill(
  supabase: SupabaseClient,
  billId: string,
  vendorId: string,
  context: { accountId?: string | null; invoiceAccountNumbers?: string[] } = {},
): Promise<AutoApproveOutcome> {
  // The bill already exists: if the accounts cannot be read, hold it for a person rather than fail.
  let accounts: BillingAccountLike[];
  try {
    accounts = await loadBillingAccounts(supabase, vendorId);
  } catch (err) {
    console.error("[recurring-bill-rules]", err instanceof Error ? err.message : "unknown error");
    return { autoApproved: false, note: `${HELD_NOTE_PREFIX}The vendor's accounts could not be checked.` };
  }
  const account = accounts.find((a) => a.id === context.accountId) ?? null;

  // select("*") then filter, so this keeps working before the account_id column exists.
  const { data: rules } = await supabase
    .from("procurement_recurring_bill_rules")
    .select("*")
    .eq("vendor_id", vendorId)
    .eq("status", "active");
  const rule = pickRule((rules ?? []) as RecurringRuleRow[], {
    vendorHasAccounts: accounts.length > 0,
    accountId: account?.id ?? null,
  });

  const held = (reason: string): AutoApproveOutcome => ({ autoApproved: false, note: `${HELD_NOTE_PREFIX}${reason}` });

  if (!rule) {
    if (account) return held("This account is not pre-approved.");
    if (accounts.length > 0) return held("No account was selected. This vendor is pre-approved account by account.");
    return { autoApproved: false };
  }
  if (account) {
    const gate = checkAccountOnInvoice(account, context.invoiceAccountNumbers ?? []);
    if (!gate.ok) return held(gate.reason);
  }

  const { data: bill } = await supabase
    .from("vendor_bills")
    .select("id, total_amount, invoice_number, invoice_date")
    .eq("id", billId)
    .single();
  if (!bill) return { autoApproved: false };

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - DUPLICATE_LOOKBACK_DAYS);
  const { data: recentBillsRaw } = await supabase
    .from("vendor_bills")
    .select(account ? "id, invoice_number, invoice_date, total_amount, billing_account_id" : "id, invoice_number, invoice_date, total_amount")
    .eq("vendor_id", vendorId)
    .neq("id", billId)
    .not("approval_status", "in", DEAD_BILL_STATUSES_FILTER)
    .gte("invoice_date", toISODateString(cutoff));

  // Two accounts on the same plan are billed the same amount days apart, so a bill for another
  // account only counts as a duplicate when it carries the same invoice number.
  const sameNumber = (n: string | null) =>
    !!bill.invoice_number && (n ?? "").trim().toLowerCase() === bill.invoice_number.trim().toLowerCase();
  type RecentRow = RecentBillLike & { billing_account_id?: string | null };
  const comparable = ((recentBillsRaw ?? []) as unknown as RecentRow[]).filter(
    (b) => !account || !b.billing_account_id || b.billing_account_id === account.id || sameNumber(b.invoice_number),
  );

  const recentBills: RecentBillLike[] = comparable.map((b) => ({
    id: b.id,
    invoice_number: b.invoice_number,
    invoice_date: b.invoice_date,
    total_amount: Number(b.total_amount),
  }));

  const result = evaluateAutoApproval(
    rule,
    {
      total_amount: Number(bill.total_amount),
      invoice_number: bill.invoice_number,
      invoice_date: bill.invoice_date,
    },
    recentBills,
  );

  if (!result.approved) return { autoApproved: false, note: result.note };

  const { count: approvedCount } = await supabase
    .from("vendor_bills")
    .select("*", { count: "exact", head: true })
    .eq("approval_status", "approved");
  const approvalCode = generateSignedApprovalCode("bill", (approvedCount ?? 0) + 1, billId);

  const batchDate = computeBatchDate(rule.default_batch_type);
  const now = new Date().toISOString();

  const { error: updateError } = await supabase
    .from("vendor_bills")
    .update({
      approval_status: "approved",
      approved_by: null,
      approved_at: now,
      approval_code: approvalCode,
      approved_amount: Number(bill.total_amount),
      base_amount: Number(bill.total_amount),
      payment_batch_type: rule.default_batch_type,
      payment_batch_date: toISODateString(batchDate),
      payment_batch_assigned_at: now,
      auto_approved: true,
      recurring_rule_id: rule.id,
      auto_approval_note: result.note,
    })
    .eq("id", billId);

  if (updateError) {
    console.error("[recurring-bill-rules] auto-approve update failed:", updateError.message);
    return { autoApproved: false, note: result.note };
  }

  await logAudit(supabase, {
    entityType: "vendor_bill",
    entityId: billId,
    action: "update",
    performedBy: null,
    changes: {
      approval_status: { old: "pending", new: "approved" },
      auto_approved: { old: false, new: true },
      recurring_rule_id: { old: null, new: rule.id },
    },
  });

  return { autoApproved: true, note: result.note };
}

/**
 * Called on manual approval of any bill. If the rule that covers this bill hasn't had its
 * first post-rule bill confirmed yet, this bill becomes that confirmation — every later
 * bill against the rule becomes eligible to auto-approve.
 */
export async function confirmFirstBillIfNeeded(
  supabase: SupabaseClient,
  billId: string,
  vendorId: string,
  accountId: string | null = null,
): Promise<void> {
  const { data } = await supabase
    .from("procurement_recurring_bill_rules")
    .select("*")
    .eq("vendor_id", vendorId)
    .eq("status", "active");

  const rule = ((data ?? []) as (RecurringRuleRow & { first_bill_id: string | null })[]).find(
    (r) => (r.account_id ?? null) === accountId,
  );
  if (!rule || rule.first_bill_id) return;

  await supabase
    .from("procurement_recurring_bill_rules")
    .update({ first_bill_id: billId })
    .eq("id", rule.id);
}
