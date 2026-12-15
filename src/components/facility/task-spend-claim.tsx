"use client";

// A staff member who paid an approved spend from their own money claims it back here.
// Accounts then check the bill and repay (Finance > Acc Payables > Staff claims, or on this card).

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { uploadBill } from "@/components/facility/task-spend-paid";
import { todayIst } from "@/lib/payment-dates";
import { PAID_MODES, PAID_MODE_LABELS } from "@/lib/task-spend";
import { formatCurrency } from "@/lib/utils";

export function ClaimForm({
  issueId,
  prId,
  approvedAmount,
  hasBill,
  onClose,
  onSaved,
}: {
  issueId: string;
  prId: string;
  approvedAmount: number;
  hasBill: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [amount, setAmount] = useState(String(approvedAmount));
  const [paidOn, setPaidOn] = useState(todayIst());
  const [mode, setMode] = useState<string>("upi");
  const [reference, setReference] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);

  const over = Number(amount) > approvedAmount;
  const ready = Number(amount) > 0 && !over && !!paidOn && (hasBill || !!file);

  const save = async () => {
    setSaving(true);
    try {
      // The bill goes first, so a claim never reaches accounts without it.
      if (file && !(await uploadBill(issueId, prId, file))) return;
      const res = await fetch(`/api/facility/issues/${issueId}/spend/paid`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "claim",
          pr_id: prId,
          amount: Number(amount),
          paid_on: paidOn,
          paid_mode: mode,
          paid_reference: reference.trim() || null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error ?? "Could not send the claim");
        return;
      }
      toast.success("Claim sent to accounts");
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-md border border-teal-200 bg-teal-50/50 p-3 space-y-3">
      <p className="text-sm">
        Paid for this from your own money? Claim it back. Accounts check your bill and repay you, and you are told here and in your
        notifications. You can claim up to the approved {formatCurrency(approvedAmount)}.
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label htmlFor="claim-amount">Amount you paid (₹)</Label>
          <Input id="claim-amount" type="number" min={1} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="claim-date">Date you paid</Label>
          <Input id="claim-date" type="date" max={todayIst()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label>How you paid</Label>
          <Select value={mode} onValueChange={setMode}>
            <SelectTrigger className="w-full" aria-label="How you paid"><SelectValue /></SelectTrigger>
            <SelectContent>{PAID_MODES.map((m) => <SelectItem key={m} value={m}>{PAID_MODE_LABELS[m]}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="claim-ref">Reference (optional)</Label>
          <Input id="claim-ref" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="UPI ref, receipt no." />
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="claim-bill">Bill or receipt{hasBill ? " (one is already attached)" : " (needed)"}</Label>
        <Input id="claim-bill" type="file" accept="image/*,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </div>
      {over && <p className="text-sm text-red-700">The approval is for {formatCurrency(approvedAmount)}. Ask the approver to approve the extra first.</p>}
      {!hasBill && !file && <p className="text-xs text-amber-700">Attach the bill or receipt so accounts can check it.</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={!ready || saving} onClick={save}>
          {saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />} Send claim to accounts
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
      </div>
    </div>
  );
}
