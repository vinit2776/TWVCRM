// Pure rules for account-level pre-approval, shared by the upload screen (preview) and the
// server (decision), so what the uploader is told matches what happens on save.
import { evaluateAutoApproval, type RecurringBillRuleLike } from "./recurring-bill-rules";
import { formatCurrency } from "@/lib/utils";

export const MIN_ACCOUNT_KEY_LENGTH = 4;
export const HELD_NOTE_PREFIX = "Held for manual approval · ";

export interface BillingAccountLike {
  id: string;
  account_number: string;
  label: string;
}

export interface ScopedRuleLike extends Omit<RecurringBillRuleLike, "first_bill_id"> {
  first_bill_id?: string | null;
  /** null / absent = a rule for the whole vendor. */
  account_id?: string | null;
  status?: string;
}

export function normaliseAccountNumber(value: string | null | undefined): string {
  return (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// Indian mobile numbers are printed with and without the 91 country code.
const withoutCountryCode = (key: string) => (/^91\d{10}$/.test(key) ? key.slice(2) : key);

export function accountAppearsOnInvoice(accountNumber: string, invoiceNumbers: string[]): boolean {
  const key = withoutCountryCode(normaliseAccountNumber(accountNumber));
  if (key.length < MIN_ACCOUNT_KEY_LENGTH) return false;
  return invoiceNumbers.some((n) => withoutCountryCode(normaliseAccountNumber(n)) === key);
}

/** Once a vendor has accounts, only account rules apply to it. */
export function pickRule<R extends ScopedRuleLike>(
  rules: R[],
  opts: { vendorHasAccounts: boolean; accountId: string | null },
): R | null {
  const active = rules.filter((r) => (r.status ?? "active") === "active");
  if (opts.accountId) return active.find((r) => r.account_id === opts.accountId) ?? null;
  if (opts.vendorHasAccounts) return null;
  return active.find((r) => !r.account_id) ?? null;
}

export type AccountGate = { ok: true } | { ok: false; reason: string };

/** The invoice itself must show the account picked, or a person approves. */
export function checkAccountOnInvoice(account: BillingAccountLike, invoiceNumbers: string[]): AccountGate {
  if (invoiceNumbers.length === 0) {
    return { ok: false, reason: "The account number could not be read on the invoice." };
  }
  if (!accountAppearsOnInvoice(account.account_number, invoiceNumbers)) {
    return { ok: false, reason: `The invoice does not show account ${account.account_number}.` };
  }
  return { ok: true };
}

export type Verdict =
  | { kind: "none" }
  | { kind: "auto"; message: string }
  | { kind: "manual"; message: string };

/** What the upload screen says before saving. The duplicate check only runs on save. */
export function previewVerdict(input: {
  accounts: BillingAccountLike[];
  rules: ScopedRuleLike[];
  accountId: string | null;
  addingAccount: boolean;
  invoiceNumbers: string[];
  amount: number | null;
}): Verdict {
  const { accounts, rules, accountId, addingAccount, invoiceNumbers, amount } = input;
  if (addingAccount) return { kind: "manual", message: "This is the first bill for this account." };

  const account = accounts.find((a) => a.id === accountId) ?? null;
  const rule = pickRule(rules, { vendorHasAccounts: accounts.length > 0, accountId: account?.id ?? null });

  if (!account && accounts.length > 0) {
    return { kind: "manual", message: "No account is selected. This vendor is pre-approved account by account." };
  }
  if (!rule) {
    return account ? { kind: "manual", message: "This account is not pre-approved." } : { kind: "none" };
  }
  if (!rule.first_bill_id) {
    return { kind: "manual", message: "The first bill under this rule is approved by a person." };
  }
  if (account) {
    const gate = checkAccountOnInvoice(account, invoiceNumbers);
    if (!gate.ok) return { kind: "manual", message: gate.reason };
  }
  if (amount === null) return { kind: "none" };
  const result = evaluateAutoApproval({ ...rule, first_bill_id: rule.first_bill_id }, { total_amount: amount, invoice_number: null, invoice_date: "" }, []);
  if (result.approved) {
    return {
      kind: "auto",
      message: `${formatCurrency(amount)} is within the usual ${formatCurrency(rule.expected_amount)} (limit ${formatCurrency(rule.max_auto_approve_amount)}).`,
    };
  }
  return { kind: "manual", message: result.note.replace(HELD_NOTE_PREFIX, "") };
}
