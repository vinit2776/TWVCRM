"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, Paperclip } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { todayIst } from "@/lib/payment-dates";
import { PAID_MODE_LABELS, REPAY_MODES } from "@/lib/task-spend";
import { formatCurrency, formatDate } from "@/lib/utils";

interface Claim {
  id: string;
  pr_number: string;
  issue_id: string;
  issue_number: string | null;
  issue_title: string | null;
  purpose: string | null;
  amount: number;
  approved_amount: number;
  is_claim: boolean;
  paid_on: string;
  paid_mode: string | null;
  paid_reference: string | null;
  staff_id: string | null;
  staff_name: string | null;
  has_bill: boolean;
  bill_name: string | null;
  entered_at: string;
  viewer_id: string;
}

const PAY_ROLES = ["admin", "accounts"];

/**
 * Staff claims in Acc Payables: a staff member paid a task spend from their own money and is waiting
 * to get it back. The spend was already approved on the ticket; accounts check the bill and either
 * repay (date, mode, reference) or send it back with a reason. Nobody repays their own claim.
 */
export function StaffClaimsPanel({ role }: { role: string | null }) {
  const [claims, setClaims] = useState<Claim[] | null>(null);
  const [target, setTarget] = useState<{ claim: Claim; mode: "repay" | "back" } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/accounting/staff-claims");
      const json = await res.json().catch(() => ({}));
      setClaims(res.ok ? json.data ?? [] : []);
    } catch {
      setClaims([]);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const canPay = !!role && PAY_ROLES.includes(role);
  if (!canPay || !claims || claims.length === 0) return null;

  return (
    <Card className="mb-4 p-4" data-testid="staff-claims-panel">
      <div className="mb-1 text-sm font-semibold">
        Staff claims to repay <span className="font-normal text-muted-foreground">· already approved on the task, repaid here</span>
      </div>
      <p className="mb-3 text-xs text-muted-foreground">
        A staff member paid for approved work from their own money. Open the bill, check it matches the amount, then press
        “Verify &amp; repay” and enter how and when you paid them. If something is wrong, “Send back” returns it to them with your reason.
        You cannot repay your own claim.
      </p>
      <div className="divide-y text-sm">
        {claims.map((c) => {
          const own = c.staff_id === c.viewer_id;
          return (
            <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <div className="font-medium">
                  {c.staff_name ?? "Staff member"}{" "}
                  <Link href={`/facility/issues/${c.issue_id}?focus=spend`} className="font-mono text-xs underline">{c.issue_number}</Link>{" "}
                  <span className="font-mono text-xs text-muted-foreground">{c.pr_number}</span>
                </div>
                <div className="text-xs text-muted-foreground">{c.purpose}</div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>
                    Paid {formatDate(c.paid_on)}{c.paid_mode ? ` · ${PAID_MODE_LABELS[c.paid_mode as keyof typeof PAID_MODE_LABELS] ?? c.paid_mode}` : ""}
                    {c.paid_reference ? ` · ref ${c.paid_reference}` : ""}
                    {c.is_claim && c.amount !== c.approved_amount ? ` · approved ${formatCurrency(c.approved_amount)}` : ""}
                  </span>
                  {c.has_bill ? (
                    <a className="inline-flex items-center gap-1 underline" target="_blank" rel="noreferrer"
                      href={`/api/facility/issues/${c.issue_id}/spend/bill?pr_id=${c.id}`}>
                      <Paperclip className="h-3.5 w-3.5" /> {c.bill_name ?? "Open bill"}
                    </a>
                  ) : (
                    <span className="text-amber-700">No bill attached yet — ask them to attach it on the task</span>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="font-medium">{formatCurrency(c.amount)}</span>
                <Badge variant="secondary" className="bg-orange-100 text-orange-800">{c.is_claim ? "Claim" : "Paid earlier"}</Badge>
                {own ? (
                  <span className="text-xs text-muted-foreground">Your own — someone else repays it</span>
                ) : (
                  <>
                    <Button size="sm" className="h-7" onClick={() => setTarget({ claim: c, mode: "repay" })}>Verify &amp; repay…</Button>
                    {c.is_claim && (
                      <Button size="sm" variant="outline" className="h-7" onClick={() => setTarget({ claim: c, mode: "back" })}>Send back…</Button>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {target && (
        <ClaimDialog
          claim={target.claim}
          mode={target.mode}
          onClose={() => setTarget(null)}
          onDone={async () => { setTarget(null); await load(); }}
        />
      )}
    </Card>
  );
}

function ClaimDialog({
  claim,
  mode,
  onClose,
  onDone,
}: {
  claim: Claim;
  mode: "repay" | "back";
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [repaidOn, setRepaidOn] = useState(todayIst());
  const [repayMode, setRepayMode] = useState<string>("upi");
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    setSaving(true);
    try {
      const body = mode === "repay"
        ? { action: "repaid", pr_id: claim.id, repaid_on: repaidOn, repaid_mode: repayMode, repaid_reference: reference.trim() || null }
        : { action: "return_claim", pr_id: claim.id, reason: reason.trim() };
      const res = await fetch(`/api/facility/issues/${claim.issue_id}/spend/paid`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error ?? "That did not work");
        return;
      }
      toast.success(mode === "repay" ? `Repayment to ${claim.staff_name ?? "staff"} recorded` : "Sent back to them");
      await onDone();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{mode === "repay" ? "Verify & repay" : "Send back"} — {claim.pr_number}</DialogTitle>
          <DialogDescription>
            {mode === "repay"
              ? "Only confirm after the money has actually gone to them. They are told on the task."
              : "They will see your reason on the task and can claim again after fixing it."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="rounded-lg bg-muted/50 p-3 text-sm">
            <p><strong>To:</strong> {claim.staff_name}</p>
            <p><strong>Amount:</strong> {formatCurrency(claim.amount)}</p>
            <p><strong>For:</strong> {claim.purpose}</p>
          </div>
          {mode === "repay" ? (
            <>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                <span>I have opened the bill and it matches {formatCurrency(claim.amount)}{claim.has_bill ? "" : " (no bill is attached, I am accepting it without one)"}.</span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="space-y-1">
                  <Label>Date repaid</Label>
                  <Input type="date" min={claim.paid_on} max={todayIst()} value={repaidOn} onChange={(e) => setRepaidOn(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label>How</Label>
                  <Select value={repayMode} onValueChange={setRepayMode}>
                    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>{REPAY_MODES.map((m) => <SelectItem key={m} value={m}>{PAID_MODE_LABELS[m]}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>Reference</Label>
                  <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="UTR, voucher no." />
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-1">
              <Label>What is wrong</Label>
              <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="e.g. the bill is not readable" />
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button onClick={submit} disabled={saving || (mode === "repay" ? !checked || !repaidOn : reason.trim().length < 3)}>
              {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              {mode === "repay" ? "Mark as repaid" : "Send back"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
