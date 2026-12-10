"use client";

import { useEffect, useMemo, useState } from "react";
import { Clock, ShieldCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  accountAppearsOnInvoice, MIN_ACCOUNT_KEY_LENGTH, normaliseAccountNumber, pickRule, previewVerdict, type Verdict,
} from "@/lib/procurement/billing-accounts";
import type { RecurringBillRule, VendorBillingAccount } from "@/types";

export const NEW_ACCOUNT = "__new__";
export const NO_ACCOUNT = "__none__";

export interface BillAccountValue {
  choice: string;
  number: string;
  label: string;
}

export const EMPTY_BILL_ACCOUNT: BillAccountValue = { choice: NO_ACCOUNT, number: "", label: "" };

/** Account choice and the expected outcome, shared by both invoice upload screens. */
export function useBillAccount({
  vendorId,
  poId,
  enabled,
  amount,
  invoiceNumbers,
  preselectAccountId,
}: {
  vendorId: string | null | undefined;
  poId: string | null | undefined;
  enabled: boolean;
  amount: number | null;
  invoiceNumbers: string[];
  /** Account chosen before the form opened, such as from a recurring-bill shortcut. */
  preselectAccountId?: string | null;
}) {
  const [rules, setRules] = useState<RecurringBillRule[]>([]);
  const [accounts, setAccounts] = useState<VendorBillingAccount[]>([]);
  const [requestAccountId, setRequestAccountId] = useState<string | null>(null);
  const [value, setValue] = useState<BillAccountValue>(EMPTY_BILL_ACCOUNT);

  useEffect(() => {
    setRules([]);
    setAccounts([]);
    setRequestAccountId(null);
    setValue(EMPTY_BILL_ACCOUNT);
    if (!vendorId || !enabled) return;
    let cancelled = false;
    const load = (path: string) =>
      fetch(`/api/procurement/vendors/${vendorId}/${path}`)
        .then((r) => r.json())
        .catch(() => ({}));
    Promise.all([
      load("recurring-bill-rules"),
      load(`billing-accounts${poId ? `?po_id=${poId}` : ""}`),
    ]).then(([ruleJson, accountJson]) => {
      if (cancelled) return;
      setRules(ruleJson.data ?? []);
      setAccounts(accountJson.data ?? []);
      setRequestAccountId(accountJson.request_account_id ?? null);
    });
    return () => { cancelled = true; };
  }, [vendorId, poId, enabled]);

  const numbersKey = invoiceNumbers.join("|");
  // The invoice names the account: pick it for the user, without overriding their own choice.
  useEffect(() => {
    const match = accounts.find((a) => accountAppearsOnInvoice(a.account_number, numbersKey ? numbersKey.split("|") : []));
    if (match) setValue((current) => (current.choice === NO_ACCOUNT ? { ...current, choice: match.id } : current));
  }, [accounts, numbersKey]);

  useEffect(() => {
    if (preselectAccountId && accounts.some((a) => a.id === preselectAccountId)) {
      setValue((current) => (current.choice === NO_ACCOUNT ? { ...current, choice: preselectAccountId } : current));
    }
  }, [accounts, preselectAccountId]);

  const locked = !!requestAccountId;
  const shown = useMemo(() => (requestAccountId ? { ...value, choice: requestAccountId } : value), [value, requestAccountId]);
  const adding = enabled && shown.choice === NEW_ACCOUNT;
  const accountId = enabled && accounts.some((a) => a.id === shown.choice) ? shown.choice : null;
  const verdict: Verdict = !enabled || !vendorId
    ? { kind: "none" }
    : previewVerdict({ accounts, rules, accountId, addingAccount: adding, invoiceNumbers, amount });
  const problem =
    adding && (normaliseAccountNumber(shown.number).length < MIN_ACCOUNT_KEY_LENGTH || !shown.label.trim())
      ? "Enter the account number printed on the bill and a label for it"
      : null;
  const payload = {
    billing_account_id: accountId,
    new_account: adding ? { account_number: shown.number.trim(), label: shown.label.trim() } : null,
    invoice_account_numbers: invoiceNumbers,
  };

  const rule = pickRule(rules, accountId);

  return { accounts, value: shown, setValue, locked, verdict, problem, payload, rule };
}

export function BillAccountFields({
  locked,
  accounts,
  value,
  onChange,
}: {
  locked?: boolean;
  accounts: VendorBillingAccount[];
  value: BillAccountValue;
  onChange: (value: BillAccountValue) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="billing_account">Account on this bill</Label>
        <Select value={value.choice} disabled={locked} onValueChange={(choice) => onChange({ ...value, choice })}>
          <SelectTrigger id="billing_account">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_ACCOUNT}>{accounts.length ? "Not selected" : "No account number"}</SelectItem>
            {accounts.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.account_number} · {a.label}
              </SelectItem>
            ))}
            <SelectItem value={NEW_ACCOUNT}>+ Add a new account</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {locked
            ? "Chosen on the material request."
            : "For mobile, internet and similar bills: the account, mobile or connection number printed on the bill."}
        </p>
      </div>
      {value.choice === NEW_ACCOUNT && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="account_number">Account, mobile or connection number</Label>
            <Input id="account_number" value={value.number} maxLength={60} onChange={(e) => onChange({ ...value, number: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="account_label">Label</Label>
            <Input id="account_label" value={value.label} maxLength={80} placeholder="Front desk mobile" onChange={(e) => onChange({ ...value, label: e.target.value })} />
          </div>
          {accounts.length === 0 && (
            <p className="sm:col-span-2 text-xs text-muted-foreground">
              Once a vendor has accounts, pre-approval applies account by account, not to the whole vendor.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function ApprovalVerdict({ verdict }: { verdict: Verdict }) {
  if (verdict.kind === "none") return null;
  const auto = verdict.kind === "auto";
  const Icon = auto ? ShieldCheck : Clock;
  return (
    <div
      data-testid="approval-verdict"
      className={`rounded-lg border px-4 py-3 text-sm flex items-start gap-3 ${
        auto ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-200 bg-amber-50 text-amber-900"
      }`}
    >
      <Icon className="h-4 w-4 flex-shrink-0 mt-0.5" />
      <div className="space-y-0.5">
        <p>
          <span className="font-medium">{auto ? "Expected to be auto-approved." : "Goes for approval."}</span> {verdict.message}
        </p>
        <p className="text-xs opacity-90">
          {auto ? "It goes straight to Accounts for payment." : "An admin approves it first, then it goes to Accounts."}
        </p>
      </div>
    </div>
  );
}
