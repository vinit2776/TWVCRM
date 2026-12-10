"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatCurrency } from "@/lib/utils";

export interface AggregatorPanelData {
  bookingId: string;
  aggregatorName: string;
  billingEmail: string;
  attendeeName: string;
  /** The room charge: all the aggregator is ever billed. */
  roomShare: number;
  /** Extras still to collect from the attendee. */
  extrasDue: number;
  /** Every extra on the booking, collected or not. */
  extras: { description: string; total: number }[];
}

export async function sendAggregatorProforma(bookingId: string): Promise<boolean> {
  const res = await fetch(`/api/bookings/${bookingId}/aggregator-proforma`, { method: "POST" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    toast.error(json.error || "The proforma was not sent. Send it from the booking.");
    return false;
  }
  toast.success(`Proforma sent to ${json.data.sentTo}`);
  return true;
}

/** Who pays on this booking, whether the proforma has gone, and any extras to collect. */
export function AggregatorBookingPanel({
  data,
  status,
  complimentary,
  onCollectExtras,
  onSent,
}: {
  data: AggregatorPanelData;
  status: string;
  complimentary: boolean;
  onCollectExtras: () => void;
  onSent: () => void;
}) {
  const [sentAt, setSentAt] = useState<string | null | undefined>(undefined);
  const [paymentStatus, setPaymentStatus] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/bookings/${data.bookingId}/aggregator-proforma`);
    const json = await res.json().catch(() => ({}));
    setSentAt(json.data?.sent_at ?? null);
    setPaymentStatus(json.data?.payment_status ?? null);
  }, [data.bookingId]);

  // Re-read when the booking changes, e.g. right after checkout sends it.
  useEffect(() => { load(); }, [load, status, data.roomShare]);

  const send = async () => {
    setSending(true);
    if (await sendAggregatorProforma(data.bookingId)) {
      await load();
      onSent();
    }
    setSending(false);
  };

  const live = !["cancelled", "no_show"].includes(status) && !complimentary;

  return (
    <div className="rounded-lg border border-orange-300 bg-orange-50 p-4 space-y-3">
      <p className="font-semibold text-orange-800">
        Room billed to {data.aggregatorName}. Collect only extras from the attendee.
      </p>
      {live && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-orange-900">
          <span>
            {formatCurrency(data.roomShare)}
            {paymentStatus === "paid" ? " · paid" : paymentStatus === "partially_paid" ? " · part paid" : ""}
            {sentAt ? ` · proforma sent to ${data.billingEmail}` : status === "checked_out" ? " · proforma not sent yet" : " · proforma goes after checkout"}
          </span>
          <Button variant="outline" size="sm" className="bg-white" asChild>
            <a href={`/api/bookings/${data.bookingId}/aggregator-proforma?preview=1`} target="_blank" rel="noreferrer">Preview proforma</a>
          </Button>
          {status === "checked_out" && sentAt !== undefined && (
            <Button size="sm" onClick={send} disabled={sending}>
              {sending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              {sentAt ? "Send again" : "Send proforma"}
            </Button>
          )}
        </div>
      )}
      {data.extrasDue > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          <span><b>Collect from {data.attendeeName}: {formatCurrency(data.extrasDue)}</b> for extras. The aggregator does not see this.</span>
          <Button size="sm" variant="outline" className="bg-white" onClick={onCollectExtras}>Collect</Button>
        </div>
      )}
    </div>
  );
}

/** Check Out on an aggregator booking: ask for extras, confirm who is billed, send now or later. */
export function AggregatorCheckoutDialog({
  open,
  onOpenChange,
  data,
  complimentary,
  onCollectExtras,
  onAddCharges,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: AggregatorPanelData;
  complimentary: boolean;
  onCollectExtras: () => void;
  /** Absent once a payment is recorded: charges can then only be added after checkout. */
  onAddCharges?: () => void;
  onConfirm: (send: boolean) => void;
}) {
  const [send, setSend] = useState(true);
  useEffect(() => { if (open) setSend(true); }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Check out {data.attendeeName}</DialogTitle></DialogHeader>
        {!complimentary && (
          <>
            <div className="rounded-md border border-orange-300 bg-orange-50 p-3 text-sm text-orange-900">
              <b>Bill to {data.aggregatorName}: {formatCurrency(data.roomShare)}</b>
              <div className="text-xs">Booked amount only</div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} />
              Send the proforma to {data.billingEmail}
            </label>
          </>
        )}
        <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900 space-y-2">
          <div>
            <b>Any extra charges for {data.attendeeName}?</b>
            <div className="text-xs">Collected from them directly. {data.aggregatorName} is not billed for extras.</div>
          </div>
          {data.extras.length > 0 && (
            <ul className="space-y-0.5 text-xs">
              {data.extras.map((e, i) => (
                <li key={i} className="flex justify-between gap-2"><span>{e.description}</span><span>{formatCurrency(e.total)}</span></li>
              ))}
            </ul>
          )}
          {data.extrasDue > 0 && <div><b>Still to collect: {formatCurrency(data.extrasDue)}</b></div>}
          <div className="flex flex-wrap items-center gap-2">
            {onAddCharges && (
              <Button size="sm" variant="outline" className="bg-white" onClick={() => { onOpenChange(false); onAddCharges(); }}>
                Add extra charges
              </Button>
            )}
            {data.extrasDue > 0 && (
              <Button size="sm" variant="outline" className="bg-white" onClick={() => { onOpenChange(false); onCollectExtras(); }}>
                Collect now
              </Button>
            )}
          </div>
          {!onAddCharges && (
            <div className="text-xs">A payment is already recorded, so add any more with Add Charge right after checkout.</div>
          )}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button size="sm" onClick={() => { onOpenChange(false); onConfirm(send && !complimentary); }}>
            {send && !complimentary ? "Check out and send" : "Check out"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
