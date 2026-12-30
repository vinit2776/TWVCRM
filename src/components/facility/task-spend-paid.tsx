"use client";

// "Already paid": a record of money that has moved, approved verbally. Nothing here pays anyone.

import { useState } from "react";
import { Loader2, Paperclip } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PROCUREMENT_DEPARTMENT_LABELS } from "@/lib/constants";
import { todayIst } from "@/lib/payment-dates";
import {
  PAID_BY,
  PAID_BY_LABELS,
  PAID_MODES,
  PAID_MODE_LABELS,
  REPAY_MODES,
  SPEND_DEPARTMENTS,
  verbalApproverBlockReason,
} from "@/lib/task-spend";
import { formatDate } from "@/lib/utils";

const NO_VENDOR = "none";
const OTHER_VENDOR = "other";

export interface PaidOptions {
  companies: { id: string; name: string; brand_name: string | null }[];
  default_company_id: string | null;
  vendors: { id: string; name: string }[];
  staff: { id: string; full_name: string }[];
  approvers: { id: string; full_name: string; role: string }[];
  viewer_id: string;
  threshold: number;
  /** Cash slips on: company cash goes on the slip, so it cannot be recorded here. */
  slips_on?: boolean;
}

export interface PaidRecord {
  id: string;
  status: string;
  spend_paid_on?: string | null;
  spend_paid_mode?: string | null;
  spend_paid_reference?: string | null;
  spend_paid_by?: string | null;
  spend_existing_ref?: string | null;
  spend_recorded_at?: string | null;
  spend_bill_name?: string | null;
  spend_repaid_on?: string | null;
  spend_repaid_mode?: string | null;
  spend_repaid_reference?: string | null;
  staff_name?: string | null;
  has_bill?: boolean;
  can_confirm?: boolean;
  can_repay?: boolean;
  spend_claim_amount?: number | null;
  can_claim?: boolean;
  can_withdraw_claim?: boolean;
  can_return_claim?: boolean;
}

export async function uploadBill(issueId: string, prId: string, file: File): Promise<boolean> {
  const form = new FormData();
  form.set("pr_id", prId);
  form.set("file", file);
  const res = await fetch(`/api/facility/issues/${issueId}/spend/bill`, { method: "POST", body: form });
  if (!res.ok) {
    const json = await res.json().catch(() => ({}));
    toast.error(json.error ?? "The bill did not upload");
    return false;
  }
  return true;
}

const modeLabel = (mode?: string | null) =>
  PAID_MODE_LABELS[mode as keyof typeof PAID_MODE_LABELS] ?? mode ?? "";

export function PaidDetails({
  record: r,
  issueId,
  onChanged,
}: {
  record: PaidRecord;
  issueId: string;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [repaidOn, setRepaidOn] = useState(todayIst());
  const [repaidMode, setRepaidMode] = useState<string>("upi");
  const [repaidRef, setRepaidRef] = useState("");

  const act = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/facility/issues/${issueId}/spend/paid`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pr_id: r.id, ...body }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error ?? "That did not work");
        return;
      }
      toast.success(done);
      await onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <p className="text-sm">
        Paid {formatDate(r.spend_paid_on!)} · {modeLabel(r.spend_paid_mode)}
        {r.spend_paid_reference ? ` · ref ${r.spend_paid_reference}` : ""}
        {" · "}{r.spend_paid_by === "staff" ? `${r.staff_name ?? "Staff"}'s own money` : PAID_BY_LABELS[r.spend_paid_by as keyof typeof PAID_BY_LABELS]}
        {r.spend_existing_ref ? ` · already entered as ${r.spend_existing_ref}` : ""}
      </p>
      {r.spend_repaid_on && (
        <p className="text-sm">
          Repaid {formatDate(r.spend_repaid_on)} · {modeLabel(r.spend_repaid_mode)}
          {r.spend_repaid_reference ? ` · ref ${r.spend_repaid_reference}` : ""}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 text-xs">
        {r.has_bill ? (
          <a className="inline-flex items-center gap-1 underline" target="_blank" rel="noreferrer"
            href={`/api/facility/issues/${issueId}/spend/bill?pr_id=${r.id}`}>
            <Paperclip className="h-3.5 w-3.5" /> {r.spend_bill_name ?? "Open bill"}
          </a>
        ) : (
          <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-amber-800">
            <Paperclip className="h-3.5 w-3.5" /> No bill yet — attach it
            <input type="file" accept="image/*,application/pdf" className="sr-only"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (file && (await uploadBill(issueId, r.id, file))) {
                  toast.success("Bill attached");
                  await onChanged();
                }
              }} />
          </label>
        )}
        {r.spend_recorded_at && <span className="text-muted-foreground">Entered {formatDate(r.spend_recorded_at)}</span>}
      </div>

      {r.can_confirm && (
        <div className="border-t pt-2 space-y-2">
          <p className="text-sm font-medium">You are named as having approved this. Did you?</p>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="If not, say why" aria-label="Why you did not approve it" />
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} className="bg-green-600 hover:bg-green-700"
              onClick={() => act({ action: "confirm" }, "Confirmed")}>
              {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Yes, I approved it
            </Button>
            <Button size="sm" variant="outline" disabled={busy || reason.trim().length < 3}
              onClick={() => act({ action: "not_approved", reason: reason.trim() }, "Marked as not approved")}>
              No, I did not
            </Button>
          </div>
        </div>
      )}

      {r.can_repay && (
        <div className="border-t pt-2 space-y-2">
          <p className="text-sm font-medium">Record the repayment to {r.staff_name}</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <Input type="date" max={todayIst()} value={repaidOn} onChange={(e) => setRepaidOn(e.target.value)} aria-label="Date repaid" />
            <Select value={repaidMode} onValueChange={setRepaidMode}>
              <SelectTrigger className="w-full" aria-label="How it was repaid"><SelectValue /></SelectTrigger>
              <SelectContent>
                {REPAY_MODES.map((m) => <SelectItem key={m} value={m}>{PAID_MODE_LABELS[m]}</SelectItem>)}
              </SelectContent>
            </Select>
            <Input value={repaidRef} onChange={(e) => setRepaidRef(e.target.value)} placeholder="Reference" aria-label="Repayment reference" />
          </div>
          <Button size="sm" disabled={busy || !repaidOn}
            onClick={() => act({ action: "repaid", repaid_on: repaidOn, repaid_mode: repaidMode, repaid_reference: repaidRef.trim() || null }, "Repayment recorded")}>
            Mark as repaid
          </Button>
        </div>
      )}
    </div>
  );
}

export function RecordPaidForm({
  options,
  issueId,
  defaultPurpose,
  onClose,
  onSaved,
}: {
  options: PaidOptions;
  issueId: string;
  defaultPurpose: string;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [amount, setAmount] = useState("");
  const [vendor, setVendor] = useState(NO_VENDOR);
  const [vendorName, setVendorName] = useState("");
  const [purpose, setPurpose] = useState(defaultPurpose);
  const [companyId, setCompanyId] = useState(options.default_company_id ?? (options.companies.length === 1 ? options.companies[0].id : ""));
  const [department, setDepartment] = useState<string>("maintenance");
  const [paidOn, setPaidOn] = useState("");
  const [paidMode, setPaidMode] = useState<string>("upi");
  const [paidRef, setPaidRef] = useState("");
  const [paidBy, setPaidBy] = useState<string>("company");
  const [staffId, setStaffId] = useState("");
  const [approverId, setApproverId] = useState("");
  const [existingRef, setExistingRef] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [duplicate, setDuplicate] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const approverBlock = approverId
    ? verbalApproverBlockReason(
        options.approvers.find((a) => a.id === approverId),
        { amount: Number(amount) || 0, staffPaidId: paidBy === "staff" ? staffId || null : null },
        options.threshold
      )
    : null;
  const ready =
    Number(amount) > 0 && purpose.trim().length >= 3 && !!companyId && !!paidOn && !!approverId &&
    !approverBlock && (paidBy !== "staff" || !!staffId);

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/facility/issues/${issueId}/spend/paid`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: Number(amount),
          purpose: purpose.trim(),
          company_id: companyId,
          department,
          vendor_id: vendor !== NO_VENDOR && vendor !== OTHER_VENDOR ? vendor : null,
          vendor_name: vendor === OTHER_VENDOR ? vendorName.trim() : null,
          paid_on: paidOn,
          paid_mode: paidMode,
          paid_reference: paidRef.trim() || null,
          paid_by: paidBy,
          paid_staff_id: paidBy === "staff" ? staffId : null,
          approver_id: approverId,
          existing_ref: existingRef.trim() || null,
          confirm_duplicate: !!duplicate,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 409 && json.duplicate) {
        setDuplicate(json.duplicate);
        return;
      }
      if (!res.ok) {
        toast.error(json.error ?? "Could not save");
        return;
      }
      if (file) await uploadBill(issueId, json.data.id, file);
      toast.success(json.data.confirmed ? `Recorded as ${json.data.pr_number}` : `Recorded as ${json.data.pr_number}, waiting for confirmation`);
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  const field = (label: string, control: React.ReactNode) => (
    <div className="space-y-1">
      <Label>{label}</Label>
      {control}
    </div>
  );

  return (
    <div className="rounded-md border p-3 space-y-3">
      <p className="text-sm text-muted-foreground">
        For money already paid. This only keeps the record: it pays nobody and creates nothing in payables or petty cash.
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {field("Amount paid (₹)", <Input type="number" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount paid" />)}
        {field("Date paid", <Input type="date" max={todayIst()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} aria-label="Date paid" />)}
        {field("Payment mode",
          <Select value={paidMode} onValueChange={setPaidMode}>
            <SelectTrigger className="w-full" aria-label="Payment mode"><SelectValue /></SelectTrigger>
            <SelectContent>{PAID_MODES.map((m) => <SelectItem key={m} value={m}>{PAID_MODE_LABELS[m]}</SelectItem>)}</SelectContent>
          </Select>)}
        {field("Reference", <Input value={paidRef} onChange={(e) => setPaidRef(e.target.value)} placeholder="UTR, cheque number…" aria-label="Reference" />)}
        {field("Whose money",
          <Select value={paidBy} onValueChange={setPaidBy}>
            <SelectTrigger className="w-full" aria-label="Whose money"><SelectValue /></SelectTrigger>
            <SelectContent>{PAID_BY.filter((p) => !(options.slips_on && p === "petty_cash")).map((p) => <SelectItem key={p} value={p}>{PAID_BY_LABELS[p]}</SelectItem>)}</SelectContent>
          </Select>)}
        {paidBy === "staff" && field("Who paid (to be repaid)",
          <Select value={staffId} onValueChange={setStaffId}>
            <SelectTrigger className="w-full" aria-label="Who paid"><SelectValue placeholder="Choose" /></SelectTrigger>
            <SelectContent>{options.staff.map((s) => <SelectItem key={s.id} value={s.id}>{s.full_name}</SelectItem>)}</SelectContent>
          </Select>)}
        {field("Approved verbally by",
          <Select value={approverId} onValueChange={setApproverId}>
            <SelectTrigger className="w-full" aria-label="Approved verbally by"><SelectValue placeholder="Choose" /></SelectTrigger>
            <SelectContent>
              {options.approvers.map((a) => (
                <SelectItem key={a.id} value={a.id}>{a.full_name}{a.id === options.viewer_id ? " (me)" : ""}</SelectItem>
              ))}
            </SelectContent>
          </Select>)}
        {field("Vendor",
          <Select value={vendor} onValueChange={setVendor}>
            <SelectTrigger className="w-full" aria-label="Vendor"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_VENDOR}>No vendor</SelectItem>
              <SelectItem value={OTHER_VENDOR}>Not in the list — type the name</SelectItem>
              {options.vendors.map((v) => <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>)}
            </SelectContent>
          </Select>)}
        {vendor === OTHER_VENDOR && field("Vendor name", <Input value={vendorName} onChange={(e) => setVendorName(e.target.value)} aria-label="Vendor name" />)}
      </div>
      {approverBlock && <p className="text-sm text-red-700">{approverBlock}.</p>}
      {approverId && !approverBlock && approverId !== options.viewer_id && (
        <p className="text-xs text-muted-foreground">They will be asked to confirm with one click.</p>
      )}
      {field("What was it for", <Input value={purpose} maxLength={300} onChange={(e) => setPurpose(e.target.value)} aria-label="What was it for" />)}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {field("Company",
          <Select value={companyId} onValueChange={setCompanyId}>
            <SelectTrigger className="w-full" aria-label="Company"><SelectValue placeholder="Choose" /></SelectTrigger>
            <SelectContent>{options.companies.map((c) => <SelectItem key={c.id} value={c.id}>{c.brand_name || c.name}</SelectItem>)}</SelectContent>
          </Select>)}
        {field("Budget",
          <Select value={department} onValueChange={setDepartment}>
            <SelectTrigger className="w-full" aria-label="Budget"><SelectValue /></SelectTrigger>
            <SelectContent>{SPEND_DEPARTMENTS.map((d) => <SelectItem key={d} value={d}>{PROCUREMENT_DEPARTMENT_LABELS[d]}</SelectItem>)}</SelectContent>
          </Select>)}
        {field("Bill or petty cash no.", <Input value={existingRef} onChange={(e) => setExistingRef(e.target.value)} placeholder="Only if already entered" aria-label="Bill or petty cash number" />)}
      </div>
      {field("Bill or receipt", <Input type="file" accept="image/*,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-label="Bill or receipt" />)}
      {duplicate && <p className="text-sm text-amber-700">{duplicate} on this ticket is for the same amount. Save only if this is a different payment.</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={!ready || saving} onClick={save}>
          {saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
          {duplicate ? "Save anyway" : "Save record"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
      </div>
    </div>
  );
}
