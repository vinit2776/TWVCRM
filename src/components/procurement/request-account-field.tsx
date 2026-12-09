"use client";

import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SearchableSelect } from "@/components/ui/searchable-select";
import type { ProcurementVendor, VendorBillingAccount } from "@/types";
import { NEW_ACCOUNT, NO_ACCOUNT } from "./bill-account-fields";

export interface RequestAccountValue {
  choice: string;
  vendorId: string;
  number: string;
  label: string;
}

export const emptyRequestAccount = (accountId?: string | null): RequestAccountValue => ({
  choice: accountId ?? NO_ACCOUNT, vendorId: "", number: "", label: "",
});

export function requestAccountPayload(value: RequestAccountValue) {
  if (value.choice === NEW_ACCOUNT) {
    return {
      billing_account_id: null,
      new_billing_account: { vendor_id: value.vendorId, account_number: value.number.trim(), label: value.label.trim() },
    };
  }
  return { billing_account_id: value.choice === NO_ACCOUNT ? null : value.choice, new_billing_account: null };
}

export function requestAccountProblem(value: RequestAccountValue): string | null {
  if (value.choice !== NEW_ACCOUNT) return null;
  if (!value.vendorId || value.number.trim().length < 4 || !value.label.trim()) {
    return "Choose the vendor and enter the account number and a label for the new account";
  }
  return null;
}

type Option = VendorBillingAccount & { procurement_vendors?: { name: string } | null };

export function RequestAccountField({
  value,
  onChange,
  canAdd,
}: {
  value: RequestAccountValue;
  onChange: (value: RequestAccountValue) => void;
  canAdd: boolean;
}) {
  const [accounts, setAccounts] = useState<Option[]>([]);
  const [vendors, setVendors] = useState<ProcurementVendor[]>([]);

  useEffect(() => {
    fetch("/api/procurement/billing-accounts")
      .then((r) => r.json())
      .then((j) => setAccounts(j.data ?? []))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (value.choice !== NEW_ACCOUNT || vendors.length) return;
    fetch("/api/procurement/vendors")
      .then((r) => r.json())
      .then((j) => setVendors(j.data ?? []))
      .catch(() => {});
  }, [value.choice, vendors.length]);

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="request-account">
          Recurring bill account <span className="text-xs font-normal text-muted-foreground">(phone, internet and similar)</span>
        </Label>
        <Select value={value.choice} onValueChange={(choice) => onChange({ ...value, choice })}>
          <SelectTrigger id="request-account"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_ACCOUNT}>Not an account bill</SelectItem>
            {accounts.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.procurement_vendors?.name} · {a.account_number} · {a.label}
              </SelectItem>
            ))}
            {canAdd && <SelectItem value={NEW_ACCOUNT}>+ Add a new account</SelectItem>}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          Needed for the first bill only. Later bills go under Vendor Bills, with no new request.
        </p>
      </div>
      {value.choice === NEW_ACCOUNT && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1.5">
            <Label>Vendor</Label>
            <SearchableSelect
              options={vendors.map((v) => ({ value: v.id, label: v.name }))}
              value={value.vendorId}
              onValueChange={(vendorId) => onChange({ ...value, vendorId })}
              placeholder="Select vendor"
              searchPlaceholder="Search vendors..."
              emptyMessage="No vendor found"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="request-account-number">Account, mobile or connection number</Label>
            <Input id="request-account-number" value={value.number} maxLength={60} onChange={(e) => onChange({ ...value, number: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="request-account-label">Label</Label>
            <Input id="request-account-label" value={value.label} maxLength={80} onChange={(e) => onChange({ ...value, label: e.target.value })} />
          </div>
        </div>
      )}
    </div>
  );
}
