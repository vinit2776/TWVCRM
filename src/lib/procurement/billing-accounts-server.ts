import { SupabaseClient } from "@supabase/supabase-js";
import { logAudit } from "@/lib/audit";
import { normaliseAccountNumber } from "./billing-accounts";
import type { PaymentBatchType, RecurringBillRule, VendorBillingAccount } from "@/types";

const ACCOUNT_COLUMNS = "id, vendor_id, account_number, label";

// Postgres and PostgREST codes for "the migration is not applied yet".
const MISSING_SCHEMA_CODES = ["42P01", "42703", "PGRST204", "PGRST205"];

export const isMissingAccountSchema = (code: string | undefined) => MISSING_SCHEMA_CODES.includes(code ?? "");

/** Throws on a real failure: treating "could not read" as "no accounts" would widen auto-approval. */
export async function loadBillingAccounts(supabase: SupabaseClient, vendorId: string): Promise<VendorBillingAccount[]> {
  const { data, error } = await supabase
    .from("vendor_billing_accounts")
    .select(ACCOUNT_COLUMNS)
    .eq("vendor_id", vendorId)
    .order("label");
  if (error) {
    if (isMissingAccountSchema(error.code)) return [];
    throw new Error(`Could not read the vendor's accounts: ${error.message}`);
  }
  return data ?? [];
}

export async function loadAccountContext(
  supabase: SupabaseClient,
  accountId: string,
): Promise<{ billing_account?: VendorBillingAccount | null; account_rule?: RecurringBillRule | null }> {
  const [{ data: account }, { data: rule }] = await Promise.all([
    supabase.from("vendor_billing_accounts").select(ACCOUNT_COLUMNS).eq("id", accountId).maybeSingle(),
    supabase.from("procurement_recurring_bill_rules").select("*").eq("account_id", accountId).eq("status", "active").maybeSingle(),
  ]);
  return { billing_account: account, account_rule: rule };
}

/** Adds the account if it is new (same number reuses the saved one) and ties the bill to it. */
export async function linkBillToAccount(
  admin: SupabaseClient,
  input: {
    billId: string;
    vendorId: string;
    userId: string;
    accountId: string | null;
    newAccount: { account_number: string; label: string } | null;
  },
): Promise<{ accountId: string | null; warning?: string }> {
  const { billId, vendorId, userId, newAccount } = input;
  let accountId = input.accountId;
  const failed = {
    accountId: null,
    warning: "The bill was saved, but its account was not. It has gone for manual approval.",
  };

  if (!accountId && newAccount) {
    const key = normaliseAccountNumber(newAccount.account_number);
    const { data: created, error } = await admin
      .from("vendor_billing_accounts")
      .insert({ vendor_id: vendorId, account_number: newAccount.account_number, account_key: key, label: newAccount.label, created_by: userId })
      .select("id")
      .single();
    if (created) {
      accountId = created.id;
      await logAudit(admin, {
        entityType: "vendor_billing_account",
        entityId: created.id,
        action: "create",
        performedBy: userId,
        changes: { vendor_id: { old: null, new: vendorId }, label: { old: null, new: newAccount.label } },
      });
    } else if (error?.code === "23505") {
      const { data: existing } = await admin
        .from("vendor_billing_accounts")
        .select("id")
        .eq("vendor_id", vendorId)
        .eq("account_key", key)
        .single();
      accountId = existing?.id ?? null;
    }
    if (!accountId) {
      console.error("[billing-accounts] saving an account failed:", error?.code);
      return failed;
    }
  }
  if (!accountId) return { accountId: null };

  const { error: linkError } = await admin.from("vendor_bills").update({ billing_account_id: accountId }).eq("id", billId);
  if (linkError) {
    console.error("[billing-accounts] linking a bill failed:", linkError.code);
    return failed;
  }
  return { accountId };
}

/**
 * The approver's "pre-approve future bills for this account". The bill being approved is
 * both the rule's anchor and its confirmed first bill. Replaces an earlier rule for the
 * account. Returns a message when it could not be saved.
 */
export async function preapproveAccount(
  supabase: SupabaseClient,
  input: {
    vendorId: string;
    accountId: string;
    billId: string;
    userId: string;
    batchType: PaymentBatchType;
    expected_amount: number;
    tolerance_percent: number;
    max_auto_approve_amount: number;
    billing_cycle: "monthly" | "quarterly" | "yearly";
    department: string;
  },
): Promise<string | null> {
  const { error: pauseError } = await supabase
    .from("procurement_recurring_bill_rules")
    .update({ status: "paused" })
    .eq("account_id", input.accountId)
    .eq("status", "active");
  if (pauseError) return pauseError.message;

  const values = {
    vendor_id: input.vendorId,
    account_id: input.accountId,
    department: input.department,
    billing_cycle: input.billing_cycle,
    expected_amount: input.expected_amount,
    tolerance_percent: input.tolerance_percent,
    max_auto_approve_amount: input.max_auto_approve_amount,
    default_batch_type: input.batchType,
    anchor_bill_id: input.billId,
    first_bill_id: input.billId,
    created_by: input.userId,
  };
  const { data: rule, error } = await supabase.from("procurement_recurring_bill_rules").insert(values).select("id").single();
  if (error || !rule) return error?.message ?? "Could not save the rule";

  await logAudit(supabase, {
    entityType: "recurring_bill_rule",
    entityId: rule.id,
    action: "create",
    performedBy: input.userId,
    changes: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { old: null, new: v }])),
  });
  return null;
}
