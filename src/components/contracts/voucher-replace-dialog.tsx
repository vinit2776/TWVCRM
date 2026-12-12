"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Loader2, ShieldCheck, CheckCircle2, AlertTriangle, Clock, XCircle } from "lucide-react";
import { toast } from "sonner";
import { VOUCHER_REPLACEMENT_EXPIRY_HOURS } from "@/lib/voucher-replacement-approval";

interface VoucherReplaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contractId: string;
  issuanceId: string;
  seatNumber: number;
  currentVoucherCode: string;
  seatEmail?: string;
  onSuccess: () => void;
}

type Step = "confirm" | "waiting" | "approved" | "rejected" | "expired" | "success";

interface ReplacementRequest {
  id: string;
  status: string;
  reason: string | null;
  rejection_reason: string | null;
  consumed_at: string | null;
  acted_at?: string | null;
  actor?: { full_name: string; role: string } | { full_name: string; role: string }[] | null;
}

const POLL_MS = 10_000;
const REJECTION_VISIBLE_MS = 7 * 24 * 60 * 60 * 1000;

function actorOf(req: ReplacementRequest | null) {
  const a = req?.actor;
  return Array.isArray(a) ? a[0] : a;
}

export function VoucherReplaceDialog({
  open,
  onOpenChange,
  contractId,
  issuanceId,
  seatNumber,
  currentVoucherCode,
  seatEmail,
  onSuccess,
}: VoucherReplaceDialogProps) {
  const [step, setStep] = useState<Step>("confirm");
  const [reason, setReason] = useState("");
  const [request, setRequest] = useState<ReplacementRequest | null>(null);
  const [loading, setLoading] = useState(false);
  const [newVoucherCode, setNewVoucherCode] = useState("");
  // Shown beside the Replace button rather than in a toast.
  const [replaceError, setReplaceError] = useState<string | null>(null);
  const baseUrl = `/api/contracts/${contractId}/vouchers/${issuanceId}`;
  const stepRef = useRef(step);
  stepRef.current = step;

  const applyRequest = useCallback((req: ReplacementRequest | null) => {
    setRequest(req);
    if (!req) return;
    if (req.status === "pending") setStep("waiting");
    else if (req.status === "approved" && !req.consumed_at) setStep("approved");
    else if (req.status === "rejected") setStep("rejected");
    else if (req.status === "expired") setStep("expired");
    if (req.reason) setReason((r) => r || req.reason || "");
  }, []);

  const fetchRequest = useCallback(async () => {
    try {
      const res = await fetch(`${baseUrl}/replace-request`, { cache: "no-store" });
      if (!res.ok) return null;
      const json = await res.json();
      return (json.data ?? null) as ReplacementRequest | null;
    } catch {
      return null;
    }
  }, [baseUrl]);

  // On open, pick up where the user left off (a request already waiting or approved).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      const req = await fetchRequest();
      if (cancelled || !req) return;
      // Open requests resume. A recent rejection is shown once so the requester sees why;
      // older rejected/expired/used requests are history, not the current state.
      const recentlyRejected =
        req.status === "rejected" && !!req.acted_at && Date.now() - new Date(req.acted_at).getTime() < REJECTION_VISIBLE_MS;
      if (req.status === "pending" || (req.status === "approved" && !req.consumed_at) || recentlyRejected) applyRequest(req);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, fetchRequest, applyRequest]);

  // While waiting, check for the decision.
  useEffect(() => {
    if (!open || step !== "waiting") return;
    const t = setInterval(async () => {
      const req = await fetchRequest();
      if (req && stepRef.current === "waiting") applyRequest(req);
    }, POLL_MS);
    return () => clearInterval(t);
  }, [open, step, fetchRequest, applyRequest]);

  const resetState = () => {
    setStep("confirm");
    setReason("");
    setRequest(null);
    setLoading(false);
    setNewVoucherCode("");
    setReplaceError(null);
  };

  const handleClose = (isOpen: boolean) => {
    if (!isOpen) resetState();
    onOpenChange(isOpen);
  };

  // Step 1: ask Admins and Managers to approve
  const handleRequestApproval = async () => {
    if (!reason.trim()) {
      toast.error("Please enter a reason for replacement");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`${baseUrl}/replace-request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      const json = await res.json();
      if (res.ok) {
        applyRequest(json.data as ReplacementRequest);
        toast.success(json.reused ? "A request is already open for this voucher" : "Approval requested from Admins and Managers");
      } else {
        toast.error(json.error || "Failed to request approval");
      }
    } catch {
      toast.error("Failed to request approval");
    } finally {
      setLoading(false);
    }
  };

  // Step 3: approved, so complete the replacement (uses the approval once)
  const handleReplace = async () => {
    if (!request) return;
    setLoading(true);
    setReplaceError(null);
    try {
      const res = await fetch(`${baseUrl}/replace`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approval_id: request.id, revoke_reason: reason.trim() }),
      });
      const json = await res.json();
      if (res.ok) {
        setNewVoucherCode(json.new_voucher_code || "");
        setStep("success");
        toast.success("Voucher replaced successfully");
        onSuccess();
      } else {
        setReplaceError(json.error || "Replacement failed");
      }
    } catch {
      setReplaceError("Replacement failed — check your connection and try again.");
    } finally {
      setLoading(false);
    }
  };

  const actor = actorOf(request);

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-orange-600" />
            Replace Voucher — Seat #{seatNumber}
          </DialogTitle>
          <DialogDescription>
            {step === "confirm" && "This will revoke the current voucher and issue a new one."}
            {step === "waiting" && "Waiting for an Admin or Manager to approve."}
            {step === "approved" && "Approved. You can now complete the replacement."}
            {step === "rejected" && "This request was rejected."}
            {step === "expired" && "This request expired without a decision."}
            {step === "success" && "Voucher has been replaced successfully."}
          </DialogDescription>
        </DialogHeader>

        {/* Step 1: Confirm & enter reason */}
        {step === "confirm" && (
          <div className="space-y-4">
            <div className="rounded-md border p-3 bg-muted/50 text-sm space-y-1">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Current Code</span>
                <span className="font-mono font-medium">{currentVoucherCode}</span>
              </div>
              {seatEmail && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Occupant</span>
                  <span>{seatEmail}</span>
                </div>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="reason">Reason for Replacement</Label>
              <Textarea
                id="reason"
                placeholder="e.g., Device change — new laptop"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={3}
              />
            </div>

            <div className="flex items-start gap-2 text-xs text-muted-foreground">
              <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
              <span>
                An <strong>Admin</strong> or <strong>Manager</strong> must approve this. They are notified in the CRM and by email,
                and approve it on the Approvals page. If it is urgent, ask one of them to open Approvals.
              </span>
            </div>

            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => handleClose(false)}>
                Cancel
              </Button>
              <Button
                onClick={handleRequestApproval}
                disabled={loading || !reason.trim()}
                className="bg-orange-600 hover:bg-orange-700 text-white"
              >
                {loading ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Requesting...
                  </>
                ) : (
                  "Request approval"
                )}
              </Button>
            </div>
          </div>
        )}

        {/* Step 2: Waiting for the decision */}
        {step === "waiting" && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              <Clock className="h-4 w-4 mt-0.5 shrink-0" />
              <div className="space-y-1">
                <p className="font-medium">Waiting for approval</p>
                <p className="text-xs">
                  Any Admin or Manager can approve. If nobody has acted, ask one of them to open <strong>Approvals</strong> in the CRM.
                  The request expires after {VOUCHER_REPLACEMENT_EXPIRY_HOURS} hours. You can close this window; reopen it later to continue.
                </p>
              </div>
            </div>
            <div className="flex justify-end">
              <Button variant="outline" onClick={() => handleClose(false)}>
                Close
              </Button>
            </div>
          </div>
        )}

        {/* Step 3: Approved */}
        {step === "approved" && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-md border border-green-200 bg-green-50 p-3 text-sm text-green-900">
              <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
              <p>
                Approved{actor ? <> by <strong>{actor.full_name}</strong> ({actor.role})</> : null}. This approval can be used once.
              </p>
            </div>

            {replaceError && (
              <p role="alert" className="text-sm text-red-600">{replaceError}</p>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => handleClose(false)}>
                Later
              </Button>
              <Button
                onClick={handleReplace}
                disabled={loading}
                className="bg-orange-600 hover:bg-orange-700 text-white"
              >
                {loading ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    Replacing...
                  </>
                ) : (
                  "Replace voucher now"
                )}
              </Button>
            </div>
          </div>
        )}

        {/* Rejected / expired */}
        {(step === "rejected" || step === "expired") && (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900">
              <XCircle className="h-4 w-4 mt-0.5 shrink-0" />
              <div>
                {step === "rejected" ? (
                  <>
                    <p>
                      Rejected{actor ? <> by <strong>{actor.full_name}</strong></> : null}.
                    </p>
                    {request?.rejection_reason && <p className="text-xs mt-1">Reason: {request.rejection_reason}</p>}
                  </>
                ) : (
                  <p>No Admin or Manager acted within {VOUCHER_REPLACEMENT_EXPIRY_HOURS} hours.</p>
                )}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => handleClose(false)}>
                Close
              </Button>
              <Button
                onClick={() => {
                  setRequest(null);
                  setStep("confirm");
                }}
                className="bg-orange-600 hover:bg-orange-700 text-white"
              >
                Raise a new request
              </Button>
            </div>
          </div>
        )}

        {/* Success */}
        {step === "success" && (
          <div className="space-y-4">
            <div className="text-center space-y-3">
              <CheckCircle2 className="h-12 w-12 text-green-600 mx-auto" />
              <div>
                <p className="text-sm text-muted-foreground">Old code revoked</p>
                <p className="font-mono text-sm line-through text-red-500">{currentVoucherCode}</p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">New code issued</p>
                <p className="font-mono text-lg font-bold text-green-700">{newVoucherCode}</p>
              </div>
            </div>

            <div className="flex justify-end">
              <Button onClick={() => handleClose(false)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
