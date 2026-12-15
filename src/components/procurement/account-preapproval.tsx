"use client";

import { CheckCircle2, Clock } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  PROCUREMENT_DEPARTMENT_LABELS,
  RECURRING_BILL_RULE_DEFAULT_TOLERANCE_PERCENT,
  RECURRING_BILL_RULE_DEPARTMENTS,
} from "@/lib/constants";
import { HELD_NOTE_PREFIX } from "@/lib/procurement/billing-accounts";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { VendorBill } from "@/types";

export interface PreapprovalValue {
  enabled: boolean;
  /** Empty = use the default worked out from this bill. */
  expected: string;
  tolerance: string;
  cap: string;
  cycle: "monthly" | "quarterly" | "yearly";
  department: (typeof RECURRING_BILL_RULE_DEPARTMENTS)[number];
}

export const EMPTY_PREAPPROVAL: PreapprovalValue = {
  enabled: false,
  expected: "",
  tolerance: String(RECURRING_BILL_RULE_DEFAULT_TOLERANCE_PERCENT),
  cap: "",
  cycle: "monthly",
  department: "administration",
};

const defaultCap = (total: number) => Math.ceil((total * 1.25) / 100) * 100;

export function preapprovalPayload(value: PreapprovalValue, billTotal: number) {
  return {
    expected_amount: value.expected === "" ? billTotal : Number(value.expected),
    tolerance_percent: Number(value.tolerance),
    max_auto_approve_amount: value.cap === "" ? defaultCap(billTotal) : Number(value.cap),
    billing_cycle: value.cycle,
    department: value.department,
  };
}

export function preapprovalProblem(value: PreapprovalValue, billTotal: number): string | null {
  const p = preapprovalPayload(value, billTotal);
  if (!(p.expected_amount > 0)) return "Enter the usual amount for this account";
  if (value.tolerance === "" || !(p.tolerance_percent >= 0 && p.tolerance_percent <= 100)) return "Allowed difference must be between 0 and 100%";
  if (!(p.max_auto_approve_amount >= p.expected_amount)) return "The limit cannot be lower than the usual amount";
  return null;
}

export function PreapproveAccountFields({
  bill,
  value,
  onChange,
  alwaysOn,
}: {
  bill: VendorBill;
  value: PreapprovalValue;
  onChange: (value: PreapprovalValue) => void;
  /** Show the limits without the tick-box, for a form whose whole purpose is the setup. */
  alwaysOn?: boolean;
}) {
  const total = Number(bill.total_amount);
  const existing = bill.account_rule;
  const set = (patch: Partial<PreapprovalValue>) => onChange({ ...value, ...patch });

  return (
    <div className={alwaysOn ? "space-y-3" : "space-y-3 rounded-lg border px-3 py-3"}>
      {!alwaysOn && <label className="flex items-start gap-2 text-sm cursor-pointer">
        <input type="checkbox" className="mt-1" checked={value.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <span>
          <span className="font-medium">
            {existing ? "Replace this account's pre-approval" : "Pre-approve future bills for this account"}
          </span>
          <span className="block text-xs text-muted-foreground">
            {bill.billing_account?.account_number} · {bill.billing_account?.label}
            {existing ? ` · now ${formatCurrency(existing.expected_amount)} ±${existing.tolerance_percent}%` : ""}
          </span>
        </span>
      </label>}
      {(alwaysOn || value.enabled) && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="pre-expected">Usual amount before GST (₹)</Label>
              <Input id="pre-expected" type="number" min="0.01" step="0.01" value={value.expected} placeholder={String(total)} onChange={(e) => set({ expected: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="pre-tolerance">Allowed difference (%)</Label>
              <Input id="pre-tolerance" type="number" min="0" max="100" value={value.tolerance} onChange={(e) => set({ tolerance: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="pre-cap">Never above (₹)</Label>
              <Input id="pre-cap" type="number" min="0.01" step="0.01" value={value.cap} placeholder={String(defaultCap(total))} onChange={(e) => set({ cap: e.target.value })} />
            </div>
            <div className="space-y-1">
              <Label>Billed</Label>
              <Select value={value.cycle} onValueChange={(v) => set({ cycle: v as PreapprovalValue["cycle"] })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="monthly">Monthly</SelectItem>
                  <SelectItem value="quarterly">Quarterly</SelectItem>
                  <SelectItem value="yearly">Yearly</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1 col-span-2">
              <Label>Department</Label>
              <Select value={value.department} onValueChange={(v) => set({ department: v as PreapprovalValue["department"] })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {RECURRING_BILL_RULE_DEPARTMENTS.map((d) => (
                    <SelectItem key={d} value={d}>{PROCUREMENT_DEPARTMENT_LABELS[d] ?? d}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Later bills within these limits are paid in the payment batch chosen above, without another approval.
          </p>
        </>
      )}
    </div>
  );
}

/** The auto-approval outcome, stated at the top of the bill. */
export function AutoApprovalBanner({ bill }: { bill: VendorBill }) {
  // approved_by is set once a person has approved it, e.g. after an auto-approval was reversed.
  if (bill.auto_approved && bill.approval_status === "approved" && !bill.approved_by) {
    return (
      <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 flex items-start gap-3" data-testid="auto-approval-banner">
        <CheckCircle2 className="h-4 w-4 flex-shrink-0 mt-0.5" />
        <p>
          {/* Once money has moved, a scheduled date would only mislead. */}
          <span className="font-medium">{bill.payment_status === "unpaid" ? "Auto-approved and sent to Accounts." : "Auto-approved."}</span>
          {bill.payment_status === "unpaid" && bill.payment_batch_date ? ` Payment date ${formatDate(bill.payment_batch_date)}.` : ""}
          {bill.auto_approval_note ? ` ${bill.auto_approval_note.replace("Auto-approved · ", "")}` : ""}
        </p>
      </div>
    );
  }
  if (bill.approval_status === "pending" && bill.auto_approval_note?.startsWith(HELD_NOTE_PREFIX)) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 flex items-start gap-3" data-testid="auto-approval-banner">
        <Clock className="h-4 w-4 flex-shrink-0 mt-0.5" />
        <p>
          <span className="font-medium">Sent for approval.</span> {bill.auto_approval_note.replace(HELD_NOTE_PREFIX, "")}
        </p>
      </div>
    );
  }
  return null;
}
