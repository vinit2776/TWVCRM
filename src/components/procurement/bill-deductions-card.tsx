"use client";

import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Loader2, Paperclip, Plus, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import {
  acceptedDeductionTotal,
  creditNoteAwaited,
  deductionGross,
  validateDecision,
  type DeductionLike,
} from "@/lib/procurement/bill-deductions";
import {
  BillDeductionsEditor,
  draftProblem,
  draftsToPayload,
  newDeductionDraft,
  uploadDeductionFile,
  type DeductionDraft,
} from "@/components/procurement/bill-deductions-editor";

export interface DeductionRow {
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
  /** The signed-in user may accept / change / reject claims (admin) and the bill is pending. */
  canDecide?: boolean;
  /** Reports the loaded rows so the bill page can gate Approve and show the net figure. */
  onLoaded?: (rows: DeductionRow[]) => void;
  /** Called after a change so the bill page can reload (an approved bill goes back to pending). */
  onChanged: () => void | Promise<void>;
}

/**
 * The deductions on a bill, with "Add a deduction". Deciding a claim is the approver's and comes
 * in a later change; here a claim is shown as awaiting decision and its adder can withdraw it.
 * Adding to an approved bill asks first, because it sends the bill back for approval.
 */
export function BillDeductionsCard({ billId, approvalStatus, paymentStatus, totalAmount, gstAmount, canDecide, onLoaded, onChanged }: Props) {
  const [rows, setRows] = useState<DeductionRow[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<DeductionDraft>(newDeductionDraft());
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/procurement/bills/${billId}/deductions`);
    const json = await res.json().catch(() => null);
    const next = res.ok ? (json?.data as DeductionRow[]) : [];
    setRows(next);
    onLoaded?.(next);
  }, [billId, onLoaded]);
  useEffect(() => { void load(); }, [load]);

  const locked = approvalStatus === "withdrawn" || paymentStatus !== "unpaid";
  const wasApproved = approvalStatus === "approved";
  const visible = (rows ?? []).filter((r) => r.status !== "withdrawn");
  // Accepted claims count even while the bill is pending (the bill's own snapshot is zero until re-approval).
  const acceptedGross = acceptedDeductionTotal(visible.map(toLike));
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
          {r.status === "claimed" && canDecide && !locked && (
            <DecisionPanel billId={billId} row={r} onDone={async () => { await load(); await onChanged(); }} />
          )}
          {(r.status === "claimed" || r.status === "accepted") && !(approvalStatus === "withdrawn") && !r.files.some((f) => f.file_role === "credit_note") && (
            <AttachCreditNote billId={billId} row={r} onDone={async () => { await load(); await onChanged(); }} />
          )}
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
            alreadyDeducted={acceptedGross}
            single
          />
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

function toLike(r: DeductionRow): DeductionLike {
  return {
    kind: r.kind, status: r.status,
    claimed_amount: Number(r.claimed_amount), claimed_gst: Number(r.claimed_gst),
    accepted_amount: r.accepted_amount == null ? null : Number(r.accepted_amount),
    accepted_gst: r.accepted_gst == null ? null : Number(r.accepted_gst),
    hasCreditNoteFile: r.files.some((f) => f.file_role === "credit_note"),
  };
}

/** True when the accepted deduction still waits for the vendor's credit note file. Used by the bill page. */
export function rowAwaitsCreditNote(r: DeductionRow): boolean {
  return creditNoteAwaited(toLike(r));
}

/** The approver's decision on one claim: accept as claimed, accept for less, or reject. */
function DecisionPanel({ billId, row, onDone }: { billId: string; row: DeductionRow; onDone: () => void | Promise<void> }) {
  const [mode, setMode] = useState<"accept" | "change" | "reject">("accept");
  const [amount, setAmount] = useState(String(row.claimed_amount));
  const [gst, setGst] = useState(String(row.claimed_gst));
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    const body =
      mode === "reject"
        ? ({ decision: "reject", note } as const)
        : ({
            decision: "accept",
            accepted_amount: mode === "accept" ? Number(row.claimed_amount) : parseFloat(amount),
            accepted_gst: row.kind === "damage_recovery" ? 0 : mode === "accept" ? Number(row.claimed_gst) : parseFloat(gst) || 0,
            note: note.trim() || undefined,
          } as const);
    const problem = validateDecision(
      { kind: row.kind, claimed_amount: Number(row.claimed_amount), claimed_gst: Number(row.claimed_gst) },
      body.decision === "reject"
        ? { decision: "reject", note }
        : { decision: "accept", acceptedAmount: body.accepted_amount, acceptedGst: body.accepted_gst, note },
    );
    if (problem) { toast.error(problem); return; }
    setSaving(true);
    try {
      const res = await fetch(`/api/procurement/bills/${billId}/deductions/${row.id}/decide`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(typeof json.error === "string" ? json.error : "Could not save the decision"); return; }
      toast.success(mode === "reject" ? "Deduction rejected" : "Deduction accepted");
      await onDone();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50/50 p-2.5">
      <div className="flex flex-wrap gap-3 text-sm">
        {([["accept", `Accept ${formatCurrency(deductionGross(row.claimed_amount, row.claimed_gst))}`], ["change", "Change amount"], ["reject", "Reject"]] as const).map(([m, label]) => (
          <label key={m} className="flex items-center gap-1.5">
            <input type="radio" name={`decide-${row.id}`} checked={mode === m} onChange={() => setMode(m)} /> {label}
          </label>
        ))}
      </div>
      {mode === "change" && (
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1"><Label className="text-xs">Accepted amount before GST (₹)</Label><Input type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
          <div className="space-y-1"><Label className="text-xs">Accepted GST (₹)</Label><Input type="number" step="0.01" disabled={row.kind === "damage_recovery"} value={row.kind === "damage_recovery" ? "0" : gst} onChange={(e) => setGst(e.target.value)} /></div>
        </div>
      )}
      {mode !== "accept" && (
        <div className="space-y-1">
          <Label className="text-xs">{mode === "reject" ? "Why are you rejecting it? (required)" : "Why was the amount changed? (required)"}</Label>
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Visible to the uploader and Accounts" />
        </div>
      )}
      <Button size="sm" disabled={saving} onClick={submit}>
        {saving && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />} Save decision
      </Button>
    </div>
  );
}

/** Attaches the vendor's credit note to a claim, in any approval state (it often arrives late). */
function AttachCreditNote({ billId, row, onDone }: { billId: string; row: DeductionRow; onDone: () => void | Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const awaited = row.status === "accepted";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {awaited && <span className="text-amber-700">Vendor credit note awaited.</span>}
      <label className="inline-flex cursor-pointer items-center gap-1 rounded border bg-white px-2 py-0.5 hover:bg-muted">
        {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />} Attach credit note
        <input
          type="file" className="hidden" accept=".pdf,.jpg,.jpeg,.png,.webp" disabled={busy}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            setBusy(true);
            try {
              const up = await uploadDeductionFile(file);
              const res = await fetch(`/api/procurement/bills/${billId}/deductions/${row.id}/files`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ files: [{ ...up, file_role: "credit_note" }] }),
              });
              const json = await res.json().catch(() => ({}));
              if (!res.ok) { toast.error(typeof json.error === "string" ? json.error : "Could not attach the file"); return; }
              toast.success("Credit note attached");
              await onDone();
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Upload failed");
            } finally {
              setBusy(false);
            }
          }}
        />
      </label>
    </div>
  );
}
