"use client";

import { useState } from "react";
import { Ban } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { ActionFactsStrip } from "@/components/click-confidence/action-tip";
import { PROPOSAL_ACTIONS } from "@/lib/click-confidence/proposal-actions";

const MIN_REASON = 10;

/**
 * Confirms a proposal withdrawal. The server decides whether it is allowed
 * (a live or draft contract blocks it); `blockedReason` only lets the dialog
 * say so before anyone types a reason.
 */
export function WithdrawProposalDialog({
  open, onOpenChange, proposalId, proposalNumber, blockedReason, onWithdrawn,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  proposalId: string;
  proposalNumber: string;
  blockedReason: string | null;
  onWithdrawn: () => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      const res = await fetch(`/api/proposals/${proposalId}/withdraw`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json.error || "Could not withdraw the proposal");
        return;
      }
      const d = json.data ?? {};
      const parts = [`${proposalNumber} withdrawn`];
      if (d.links_cancelled > 0) parts.push(`${d.links_cancelled} payment link${d.links_cancelled > 1 ? "s" : ""} cancelled`);
      if (d.refund_due > 0) parts.push(`₹${Number(d.refund_due).toLocaleString("en-IN")} flagged for refund`);
      toast.success(parts.join(" · "));
      if (d.links_failed > 0) {
        toast.warning(`Razorpay did not confirm cancelling ${d.links_failed} link${d.links_failed > 1 ? "s" : ""}. Any payment on it is still recorded and won't revive the proposal.`);
      }
      setReason("");
      onOpenChange(false);
      onWithdrawn();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Ban className="h-5 w-5 text-red-600" />
            Withdraw {proposalNumber}?
          </DialogTitle>
        </DialogHeader>
        {blockedReason ? (
          <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{blockedReason}</p>
        ) : (
          <>
            <ActionFactsStrip action={PROPOSAL_ACTIONS.withdraw} />
            <div className="space-y-1.5">
              <Label htmlFor="withdraw-reason">Why is it being withdrawn?</Label>
              <Textarea
                id="withdraw-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={3}
                placeholder="e.g. Duplicate of PROP-0223, sent by mistake"
                autoFocus
              />
              <p className="text-xs text-muted-foreground">At least {MIN_REASON} characters. Kept on the proposal.</p>
            </div>
          </>
        )}
        <DialogFooter className="gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            {blockedReason ? "Close" : "Not now"}
          </Button>
          {!blockedReason && (
            <Button variant="destructive" disabled={busy || reason.trim().length < MIN_REASON} onClick={submit}>
              {busy ? "Withdrawing…" : `Withdraw ${proposalNumber}`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
