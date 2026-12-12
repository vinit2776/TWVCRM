"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  UNPAID_EXTRAS_REASONS, UNPAID_NOTE_MIN, WAIVE_REASON_MIN, aggregatorPiDueDate, type ExtraDues,
} from "@/lib/aggregator-booking";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/utils";

export interface AggregatorPanelData {
  bookingId: string;
  aggregatorName: string;
  billingEmail: string;
  /** Credit days: the proforma falls due this long after it is sent. */
  dueDays: number;
  attendeeName: string;
  /** The room charge: all the aggregator is ever billed. */
  roomShare: number;
  /** Extras still to collect from the attendee. */
  extrasDue: number;
  /** Every extra on the booking, collected or not. */
  extras: { description: string; total: number }[];
  /** Why they were left unpaid, and any waive off. */
  dues: ExtraDues | null;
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
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [paymentStatus, setPaymentStatus] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/bookings/${data.bookingId}/aggregator-proforma`);
    const json = await res.json().catch(() => ({}));
    setSentAt(json.data?.sent_at ?? null);
    setPaymentStatus(json.data?.payment_status ?? null);
    setDueDate(json.data?.due_date ?? null);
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
          {/* When the proforma is missing, the red banner below carries Send now. */}
          {status === "checked_out" && !!sentAt && (
            <Button size="sm" onClick={send} disabled={sending}>
              {sending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              Send again
            </Button>
          )}
        </div>
      )}
      {live && status === "checked_out" && sentAt === null && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
          <span>
            <b>Checked out, but the proforma was not sent.</b> {data.aggregatorName} has not been billed and will not be reminded.
          </span>
          <Button size="sm" onClick={send} disabled={sending}>
            {sending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            Send now
          </Button>
        </div>
      )}
      {live && sentAt && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          <b>Proforma sent</b> to {data.billingEmail} on {formatDateTime(sentAt)}.
          {dueDate && paymentStatus !== "paid" ? ` Due ${formatDate(`${dueDate}T00:00:00`)}; reminders start then.` : ""}
        </div>
      )}
      {data.extrasDue > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
          <span><b>Collect from {data.attendeeName}: {formatCurrency(data.extrasDue)}</b> for extras. The aggregator does not see this.</span>
          <Button size="sm" variant="outline" className="bg-white" onClick={onCollectExtras}>Collect</Button>
        </div>
      )}
      {status === "checked_out" && data.extrasDue > 0 && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          <b>{formatCurrency(data.extrasDue)} pending since checkout.</b>
          {data.dues?.unpaid_reason ? ` ${data.dues.unpaid_reason}` : ""}
          <div className="text-xs">
            Stays under Payment pending until collected or waived off.
            {data.dues?.waive_requested_reason ? ` Waive off asked: ${data.dues.waive_requested_reason}` : ""}
          </div>
        </div>
      )}
      {Number(data.dues?.waived_amount) > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <b>{formatCurrency(Number(data.dues?.waived_amount))} waived off.</b> {data.dues?.waived_reason}
        </div>
      )}
    </div>
  );
}

export interface UnpaidChoice { reason: string; note: string }

/**
 * Check Out on an aggregator booking. Late time and extras are settled here:
 * collecting is the main step, and leaving unpaid takes a reason.
 */
export function AggregatorCheckoutDialog({
  open,
  onOpenChange,
  data,
  complimentary,
  lateMinutes,
  onLateCharge,
  onNoLateCharge,
  onCollectExtras,
  onAddCharges,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: AggregatorPanelData;
  complimentary: boolean;
  /** Time past the booked end still to be decided on; 0 when there is nothing to decide. */
  lateMinutes: number;
  onLateCharge: () => void;
  onNoLateCharge: () => void;
  onCollectExtras: () => void;
  /** Absent when charges can't be added to this booking now. */
  onAddCharges?: () => void;
  onConfirm: (send: boolean, unpaid?: UnpaidChoice) => void;
}) {
  const [send, setSend] = useState(true);
  const [leaving, setLeaving] = useState(false);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setSend(true); setLeaving(false); setReason(""); setNote(""); setAsked(false); setError("");
  }, [open]);

  const due = complimentary ? 0 : data.extrasDue;
  const late = lateMinutes > 0;
  const lateText = lateMinutes >= 60 ? `${Math.floor(lateMinutes / 60)}h ${lateMinutes % 60}m` : `${lateMinutes} min`;

  const lateFirst = () => {
    if (late) setError("Add the late-time charge or choose No late charge first.");
    return late;
  };
  const finish = (unpaid?: UnpaidChoice) => {
    onOpenChange(false);
    onConfirm(send && !complimentary, unpaid);
  };
  const leaveUnpaid = () => {
    if (lateFirst()) return;
    if (!reason) return setError("Choose why it is not collected.");
    if (note.trim().length < UNPAID_NOTE_MIN) return setError(`Say what happened, in at least ${UNPAID_NOTE_MIN} characters.`);
    if (!asked) return setError("Tick the box to confirm you asked for the money.");
    finish({ reason, note: note.trim() });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Check out {data.attendeeName}</DialogTitle></DialogHeader>
        {!complimentary && (
          <>
            <div className="rounded-md border border-orange-300 bg-orange-50 p-3 text-sm text-orange-900">
              <b>Bill to {data.aggregatorName}: {formatCurrency(data.roomShare)}</b>
              <div className="text-xs">Room only. Extras are never billed to them.</div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} />
              Send the proforma to {data.billingEmail}
            </label>
            <div className="rounded-md border border-teal-200 bg-teal-50 p-3 text-sm text-teal-950">
              <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-teal-800">When you press the button</div>
              <ol className="list-decimal space-y-1 pl-5">
                {due > 0 ? (
                  <>
                    <li><b>Collect {formatCurrency(due)} from {data.attendeeName} first.</b> This is for extras. {data.aggregatorName} never sees it.</li>
                    <li>Then this box returns and the check-out button is available.</li>
                  </>
                ) : (
                  <>
                    <li>{data.attendeeName} is checked out.</li>
                    {send ? (
                      <>
                        <li>{data.aggregatorName} is emailed a proforma for <b>{formatCurrency(data.roomShare)}</b>, room only. Extras are not on it.</li>
                        <li>Reminders to them start from the due date, <b>{formatDate(`${aggregatorPiDueDate(data.dueDays)}T00:00:00`)}</b>.</li>
                      </>
                    ) : (
                      <li className="text-red-700"><b>Nothing is sent to {data.aggregatorName}.</b> They are not billed or reminded until you press <b>Send proforma</b> on the booking.</li>
                    )}
                  </>
                )}
              </ol>
            </div>
          </>
        )}
        {late && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 space-y-2">
            <b>Stayed {lateText} past the booked time</b>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" className="bg-white" onClick={() => { onOpenChange(false); onLateCharge(); }}>
                Add late-time charge
              </Button>
              <Button size="sm" variant="outline" className="bg-white" onClick={() => { setError(""); onNoLateCharge(); }}>
                No late charge
              </Button>
            </div>
          </div>
        )}
        <div className="rounded-md border p-3 text-sm space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <b>Any extra charges?</b>
            {onAddCharges && (
              <Button size="sm" variant="outline" onClick={() => { onOpenChange(false); onAddCharges(); }}>Add charges</Button>
            )}
          </div>
          {data.extras.length === 0 && <div className="text-xs text-muted-foreground">None added</div>}
          {data.extras.length > 0 && (
            <ul className="space-y-0.5 text-xs">
              {data.extras.map((e, i) => (
                <li key={i} className="flex justify-between gap-2"><span>{e.description}</span><span>{formatCurrency(e.total)}</span></li>
              ))}
            </ul>
          )}
        </div>
        {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
        {due <= 0 ? (
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button size="sm" onClick={() => { if (!lateFirst()) finish(); }}>
              {send && !complimentary ? "Check out and send" : "Check out"}
            </Button>
          </div>
        ) : !leaving ? (
          <div className="space-y-2">
            <Button className="w-full" onClick={() => { if (!lateFirst()) { onOpenChange(false); onCollectExtras(); } }}>
              Collect {formatCurrency(due)}
            </Button>
            <div className="flex justify-between">
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button variant="link" size="sm" className="text-muted-foreground" onClick={() => { if (!lateFirst()) setLeaving(true); }}>
                Leaving without paying?
              </Button>
            </div>
          </div>
        ) : (
          <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800 space-y-2">
            <div><b>{formatCurrency(due)} will stay pending</b><div className="text-xs">The booking is checked out without this money.</div></div>
            <select
              className="w-full rounded-md border bg-white p-2 text-sm text-foreground"
              aria-label="Why is it not collected?"
              value={reason}
              onChange={(e) => { setReason(e.target.value); setError(""); }}
            >
              <option value="">Why is it not collected?</option>
              {UNPAID_EXTRAS_REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </select>
            <Textarea
              className="bg-white text-foreground"
              rows={2}
              value={note}
              onChange={(e) => { setNote(e.target.value); setError(""); }}
              placeholder={`What happened (at least ${UNPAID_NOTE_MIN} characters)`}
            />
            <label className="flex items-start gap-2 text-xs">
              <input type="checkbox" className="mt-0.5" checked={asked} onChange={(e) => { setAsked(e.target.checked); setError(""); }} />
              I asked {data.attendeeName} to pay and could not collect it
            </label>
            <div className="flex flex-wrap justify-between gap-2">
              <Button size="sm" onClick={() => { setLeaving(false); setError(""); }}>Go back and collect</Button>
              <Button size="sm" variant="outline" className="bg-white" onClick={leaveUnpaid}>
                Check out with {formatCurrency(due)} unpaid
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Admins and managers waive off; anyone else asks them to. */
export function WaiveExtrasDialog({
  open, onOpenChange, bookingId, due, canWaive, requested, onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bookingId: string;
  due: number;
  canWaive: boolean;
  requested: string | null;
  onDone: () => void;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) { setReason(requested ?? ""); setError(""); } }, [open, requested]);

  const submit = async () => {
    if (reason.trim().length < WAIVE_REASON_MIN) return setError(`Give a reason of at least ${WAIVE_REASON_MIN} characters.`);
    setSaving(true);
    const res = await fetch(`/api/bookings/${bookingId}/extras-waiver`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: reason.trim() }),
    });
    const json = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) return setError(json.error || "That did not save. Try again.");
    toast.success(json.data?.waived ? "Waived off" : "Sent to an admin or manager");
    onOpenChange(false);
    onDone();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{canWaive ? "Waive off" : "Ask to waive off"} {formatCurrency(due)}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {canWaive ? "This money will not be collected. Your name and reason are kept." : "It stays pending until an admin or manager approves."}
        </p>
        <Textarea rows={2} value={reason} onChange={(e) => { setReason(e.target.value); setError(""); }} placeholder="Reason" />
        {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button size="sm" onClick={submit} disabled={saving}>
            {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            {canWaive ? "Waive off" : "Send request"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export type CheckoutStage = "checkout" | "sending" | "done" | "failed" | "notsent";

/** The two steps after Check out and send, so a failure is seen rather than missed. */
export function AggregatorCheckoutProgress({
  stage, attendeeName, email, amount, dueDate, onClose,
}: {
  stage: CheckoutStage | null;
  attendeeName: string;
  email: string;
  amount: number;
  dueDate: string;
  onClose: () => void;
}) {
  const finished = stage === "done" || stage === "failed" || stage === "notsent";
  const dot = (state: "ok" | "run" | "wait" | "bad") => (
    <span className={`flex h-5 w-5 flex-none items-center justify-center rounded-full text-xs text-white ${
      state === "ok" ? "bg-emerald-600" : state === "run" ? "bg-amber-500" : state === "bad" ? "bg-red-600" : "bg-gray-300"
    }`}>
      {state === "ok" ? "✓" : state === "bad" ? "!" : state === "run" ? <Loader2 className="h-3 w-3 animate-spin" /> : ""}
    </span>
  );
  const checkedOut = stage !== "checkout";
  return (
    <Dialog open={stage !== null} onOpenChange={(o) => { if (!o && finished) onClose(); }}>
      <DialogContent className="max-w-md" onInteractOutside={(e) => { if (!finished) e.preventDefault(); }}>
        <DialogHeader>
          <DialogTitle>{checkedOut ? `${attendeeName} is checked out` : `Checking out ${attendeeName}`}</DialogTitle>
        </DialogHeader>
        <ul className="space-y-2 text-sm">
          <li className="flex items-center gap-2">{dot(checkedOut ? "ok" : "run")}<span>{checkedOut ? "Checked out" : "Checking out"}</span></li>
          {stage !== "notsent" && (
            <li className="flex items-center gap-2">
              {dot(stage === "done" ? "ok" : stage === "failed" ? "bad" : stage === "sending" ? "run" : "wait")}
              <span>
                {stage === "done" ? `Proforma ${formatCurrency(amount)} sent to ${email}`
                  : stage === "failed" ? `Proforma was not sent to ${email}`
                  : stage === "sending" ? `Sending proforma to ${email}` : "Proforma to the aggregator"}
              </span>
            </li>
          )}
          {stage !== "notsent" && (
            <li className="flex items-center gap-2">
              {dot(stage === "done" ? "ok" : "wait")}
              <span className={stage === "done" ? "" : "text-muted-foreground"}>Reminders start {formatDate(`${dueDate}T00:00:00`)}</span>
            </li>
          )}
        </ul>
        {stage === "failed" && (
          <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800" role="alert">
            The aggregator has not been billed. Use <b>Send now</b> on the booking.
          </p>
        )}
        {stage === "notsent" && (
          <p className="text-sm text-muted-foreground">No proforma was sent. Press <b>Send proforma</b> on the booking when you are ready.</p>
        )}
        {!finished && <p className="text-xs text-muted-foreground"><b>Please keep this page open</b> until both steps are ticked.</p>}
        {finished && <div className="flex justify-end"><Button size="sm" onClick={onClose}>Done</Button></div>}
      </DialogContent>
    </Dialog>
  );
}
