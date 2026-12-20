"use client";

/**
 * Raise a cancellation refund again after it was rejected.
 *
 * - RaiseRefundAgainDialog: the form (amount, reason, details), posting to
 *   POST /api/bookings/[id]/refund-request. Used by Billing → Refunds and by
 *   the booking page.
 * - BookingRefundRequestsCard: on a cancelled booking, shows its refund
 *   requests (latest first) with the rejection reason, and the button when
 *   the latest one was rejected and none is still live.
 */

import { useCallback, useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, RotateCcw, IndianRupee } from "lucide-react";
import { toast } from "sonner";
import { formatCurrency, formatDateTime } from "@/lib/utils";
import {
  REFUND_REQUEST_REASON_LABELS,
  REFUND_REQUEST_STATUS_COLORS,
  REFUND_REQUEST_STATUS_LABELS,
} from "@/lib/constants";
import { LIVE_REFUND_REQUEST_STATUSES } from "@/lib/refund-reraise";
import type { RefundRequest } from "@/types";

export function RaiseRefundAgainDialog({
  bookingId, bookingNumber, previous, onClose, onSubmitted,
}: {
  bookingId: string;
  bookingNumber?: string | null;
  previous: Pick<RefundRequest, "amount_requested" | "reason" | "details" | "rejected_reason">;
  onClose: () => void;
  onSubmitted: () => void;
}) {
  const [amount, setAmount] = useState(String(Number(previous.amount_requested) || ""));
  const [reason, setReason] = useState(previous.reason in REFUND_REQUEST_REASON_LABELS ? previous.reason : "centre_at_fault");
  const [details, setDetails] = useState(previous.details ?? "");
  const [submitting, setSubmitting] = useState(false);

  const amt = parseFloat(amount);
  const invalid = !Number.isFinite(amt) || amt <= 0 || (reason === "other" && !details.trim());

  const submit = async () => {
    if (invalid) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/bookings/${bookingId}/refund-request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: amt, reason, details: details.trim() || undefined }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Could not raise the refund");
        return;
      }
      toast.success("Refund raised again — waiting for manager / admin approval");
      onSubmitted();
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RotateCcw className="h-4 w-4" />
            Raise refund again{bookingNumber ? ` — ${bookingNumber}` : ""}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          {previous.rejected_reason && (
            <div className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800">
              <span className="font-medium">Last request was rejected:</span> {previous.rejected_reason}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label className="text-xs">Refund amount</Label>
              <Input
                type="number"
                min={0.01}
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="h-9"
              />
              <p className="text-[10px] text-muted-foreground">Up to what was collected, less anything already refunded</p>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Refund reason</Label>
              <select
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="h-9 w-full px-2 rounded-md border bg-background text-sm"
              >
                {Object.entries(REFUND_REQUEST_REASON_LABELS).map(([val, label]) => (
                  <option key={val} value={val}>{label}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">
              Refund details {reason === "other" && <span className="text-destructive">*</span>}
            </Label>
            <Textarea
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              placeholder="What has changed since it was rejected? The approver sees this."
              rows={3}
              className="text-sm"
            />
          </div>
          <p className="text-[11px] text-muted-foreground">
            This goes to a manager / admin for approval. While it waits, the booking leaves the
            finance GST-invoice queue; if it is rejected again, it goes back.
          </p>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={onClose} disabled={submitting}>Cancel</Button>
            <Button onClick={submit} disabled={submitting || invalid}>
              {submitting
                ? <><Loader2 className="h-4 w-4 mr-1 animate-spin" />Sending…</>
                : "Send for approval"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Who may raise a refund again: admin, manager, or whoever created the booking. */
export function canRaiseRefund(role: string | null | undefined, userId: string | null | undefined, bookingCreatedBy: string | null | undefined): boolean {
  return role === "admin" || role === "manager" || (!!userId && userId === bookingCreatedBy);
}

export function BookingRefundRequestsCard({
  bookingId, bookingNumber, canRaise, onChanged,
}: {
  bookingId: string;
  bookingNumber?: string | null;
  canRaise: boolean;
  onChanged?: () => void;
}) {
  const [requests, setRequests] = useState<RefundRequest[] | null>(null);
  const [raising, setRaising] = useState<RefundRequest | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/refund-requests?booking_id=${bookingId}`);
    const json = await res.json().catch(() => ({}));
    setRequests(res.ok ? (json.data || []) : []);
  }, [bookingId]);

  useEffect(() => { load(); }, [load]);

  if (!requests || requests.length === 0) return null;

  const latest = requests[0];
  const hasLive = requests.some((r) => (LIVE_REFUND_REQUEST_STATUSES as readonly string[]).includes(r.status));
  const showRaise = canRaise && latest.status === "rejected" && !hasLive;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm flex items-center gap-2">
          <IndianRupee className="h-4 w-4" />
          Cancellation refund
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {requests.map((r) => (
          <div key={r.id} className="rounded-md border px-3 py-2 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">{formatCurrency(Number(r.amount_requested))}</span>
              <Badge variant="secondary" className={`text-[10px] ${REFUND_REQUEST_STATUS_COLORS[r.status] || ""}`}>
                {REFUND_REQUEST_STATUS_LABELS[r.status] || r.status}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              {REFUND_REQUEST_REASON_LABELS[r.reason] || r.reason} · asked by {r.requester?.full_name || "—"} on {formatDateTime(r.requested_at)}
            </p>
            {r.status === "rejected" && r.rejected_reason && (
              <p className="text-xs text-red-700">
                Rejected{r.rejector?.full_name ? ` by ${r.rejector.full_name}` : ""}: {r.rejected_reason}
              </p>
            )}
          </div>
        ))}
        {showRaise && (
          <Button size="sm" variant="outline" onClick={() => setRaising(latest)}>
            <RotateCcw className="h-3.5 w-3.5 mr-1" />Raise refund again
          </Button>
        )}
      </CardContent>
      {raising && (
        <RaiseRefundAgainDialog
          bookingId={bookingId}
          bookingNumber={bookingNumber}
          previous={raising}
          onClose={() => setRaising(null)}
          onSubmitted={() => { load(); onChanged?.(); }}
        />
      )}
    </Card>
  );
}
