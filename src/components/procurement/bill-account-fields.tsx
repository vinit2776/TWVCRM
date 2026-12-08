"use client";

import { Clock, ShieldCheck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Verdict } from "@/lib/procurement/billing-accounts";
import type { VendorBillingAccount } from "@/types";

export const NEW_ACCOUNT = "__new__";
export const NO_ACCOUNT = "__none__";

export interface BillAccountValue {
  choice: string;
  number: string;
  label: string;
}

export const EMPTY_BILL_ACCOUNT: BillAccountValue = { choice: NO_ACCOUNT, number: "", label: "" };

export function BillAccountFields({
  accounts,
  value,
  onChange,
}: {
  accounts: VendorBillingAccount[];
  value: BillAccountValue;
  onChange: (value: BillAccountValue) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="billing_account">Account on this bill</Label>
        <Select value={value.choice} onValueChange={(choice) => onChange({ ...value, choice })}>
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
          For mobile, internet and similar bills: the account, mobile or connection number printed on the bill.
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
      <p>
        <span className="font-medium">{auto ? "Expected to be auto-approved." : "Goes for approval."}</span> {verdict.message}
      </p>
    </div>
  );
}
