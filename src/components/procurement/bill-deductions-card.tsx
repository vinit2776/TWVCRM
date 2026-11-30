"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Loader2, Paperclip, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatCurrency, formatDate } from "@/lib/utils";
import {
  BILL_DEDUCTION_KIND_LABELS,
  BILL_DEDUCTION_REASON_LABELS,
  BILL_DEDUCTION_STATUS_COLORS,
  BILL_DEDUCTION_STATUS_LABELS,
  type BillDeductionKind,
  type BillDeductionReason,
  type BillDeductionStatus,
} from "@/lib/constants";
import { billGrossPayable, deductionGross } from "@/lib/procurement/bill-deductions";
import {
  BillDeductionsEditor,
  draftProblem,
  draftsToPayload,
  newDeductionDraft,
  type DeductionDraft,
} from "@/components/procurement/bill-deductions-editor";

interface DeductionRow {
  id: string;
  kind: BillDeductionKind;
  reason: BillDeductionReason;
  description: string;
  status: BillDeductionStatus;
  claimed_amount: number;
  claimed_gst: number;
  accepted_amount: number | null;
  accepted_gst: number | null;
  decision_note: string | null;
  credit_note_number: string | null;
  credit_note_date: string | null;
  created_at: string;
  adder: { id: string; full_name: string } | null;
  decider: { id: string; full_name: string } | null;
  files: { id: string; file_url: string; file_name: string; file_role: "credit_note" | "proof" }[];
}

interface Props {
  billId: string;
  approvalStatus: string;
  paymentStatus: string;
  totalAmount: number;
  gstAmount: number;
  /** Called after a change so the bill page can reload (an approved bill goes back to pending). */
  onChanged: () => void | Promise<void>;
}

/**
 * The deductions on a bill, with "Add a deduction". Deciding a claim is the approver's and comes
 * in a later change; here a claim is shown as awaiting decision and its adder can withdraw it.
 * Adding to an approved bill asks first, because it sends the bill back for approval.
 */
export function BillDeductionsCard({ billId, approvalStatus, paymentStatus, totalAmount, gstAmount, onChanged }: Props) {
  const [rows, setRows] = useState<DeductionRow[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<DeductionDraft>(newDeductionDraft());
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/procurement/bills/${billId}/deductions`);
    const json = await res.json().catch(() => null);
    setRows(res.ok ? (json?.data as DeductionRow[]) : []);
  }, [billId]);
  useEffect(() => { void load(); }, [load]);

  const locked = approvalStatus === "withdrawn" || paymentStatus !== "unpaid";
  const wasApproved = approvalStatus === "approved";
  const visible = (rows ?? []).filter((r) => r.status !== "withdrawn");
  const gross = billGrossPayable(totalAmount, gstAmount);
  const baseRate = totalAmount > 0 && gstAmount > 0 ? Math.round((gstAmount / totalAmount) * 10000) / 100 : 0;

  if (rows === null) return null;
  if (visible.length === 0 && locked) return null;

  const save = async () => {
    const problem = draftProblem(draft);
    if (problem) { toast.error(problem); return; }
    setSaving(true);
    try {
      const [payload] = await draftsToPayload([draft]);
      const res = await fetch(`/api/procurement/bills/${billId}/deductions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(typeof json.error === "string" ? json.error : "Could not add the deduction"); return; }
      toast.success(json.data?.approval_reset ? "Deduction added. The bill is back with the approver." : "Deduction added.");
      setAdding(false);
      setDraft(newDeductionDraft());
      await load();
      await onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not upload the files");
    } finally {
      setSaving(false);
    }
  };

  const withdraw = async (id: string) => {
    setBusyId(id);
    try {
      const res = await fetch(`/api/procurement/bills/${billId}/deductions/${id}`, { method: "DELETE" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(typeof json.error === "string" ? json.error : "Could not withdraw it"); return; }
      toast.success("Deduction withdrawn");
      await load();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-2 rounded-lg border p-3" data-testid="bill-deductions">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Discounts &amp; credit notes</h3>
        {!locked && (
          <Button size="sm" variant="outline" className="h-7" onClick={() => setAdding(true)}>
            <Plus className="mr-1 h-3.5 w-3.5" /> Add a deduction
          </Button>
        )}
      </div>

      {visible.length === 0 && <p className="text-xs text-muted-foreground">None claimed on this bill.</p>}

      {visible.map((r) => (
        <div key={r.id} className="space-y-1 rounded-md border bg-muted/20 p-2.5 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{BILL_DEDUCTION_KIND_LABELS[r.kind]}</span>
            <span className="text-xs text-muted-foreground">{BILL_DEDUCTION_REASON_LABELS[r.reason]}</span>
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${BILL_DEDUCTION_STATUS_COLORS[r.status]}`}>
              {BILL_DEDUCTION_STATUS_LABELS[r.status]}
            </span>
            <span className="ml-auto font-semibold">
              {formatCurrency(r.status === "accepted" ? deductionGross(r.accepted_amount, r.accepted_gst) : deductionGross(r.claimed_amount, r.claimed_gst))}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">{r.description}</p>
          {r.credit_note_number && (
            <p className="text-xs text-muted-foreground">
              Credit note {r.credit_note_number}{r.credit_note_date ? ` · ${formatDate(r.credit_note_date)}` : ""}
            </p>
          )}
          {r.decision_note && <p className="text-xs">Approver&apos;s note: {r.decision_note}</p>}
          <div className="flex flex-wrap items-center gap-2">
            {r.files.map((f) => (
              <a key={f.id} href={f.file_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded border bg-white px-2 py-0.5 text-xs hover:bg-muted">
                <Paperclip className="h-3 w-3" /> {f.file_role === "credit_note" ? "Credit note: " : ""}{f.file_name} <ExternalLink className="h-3 w-3" />
              </a>
            ))}
            {r.files.length === 0 && <span className="text-xs text-amber-700">No proof attached</span>}
            <span className="ml-auto text-xs text-muted-foreground">
              Added by {r.adder?.full_name ?? "—"} · {formatDate(r.created_at)}
            </span>
            {r.status === "claimed" && !locked && (
              <Button size="sm" variant="ghost" className="h-6 text-red-600" disabled={busyId === r.id} onClick={() => withdraw(r.id)}>
                {busyId === r.id ? <Loader2 className="h-3 w-3 animate-spin" /> : "Withdraw"}
              </Button>
            )}
          </div>
        </div>
      ))}

      <Dialog open={adding} onOpenChange={(o) => { if (!saving) setAdding(o); }}>
        <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{wasApproved ? "Send this bill back for approval?" : "Add a deduction"}</DialogTitle>
            {wasApproved && (
              <DialogDescription>
                This bill is approved. Adding a deduction sends it back to the approver, who must approve it again before
                Accounts can pay. Nothing is paid until then. Deductions already accepted stay accepted.
              </DialogDescription>
            )}
          </DialogHeader>
          <BillDeductionsEditor
            drafts={[draft]}
            onChange={(next) => setDraft(next[0] ?? newDeductionDraft())}
            gstRatePercent={baseRate}
            billTotal={totalAmount}
            billGst={gstAmount}
            single
          />
          <p className="text-xs text-muted-foreground">Invoice incl. GST: {formatCurrency(gross)}</p>
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={() => setAdding(false)}>Cancel</Button>
            <Button disabled={saving} onClick={save}>
              {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              {wasApproved ? "Add & send back for approval" : "Add deduction"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
