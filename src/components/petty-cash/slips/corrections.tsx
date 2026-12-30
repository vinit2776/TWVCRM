"use client";

// Putting mistakes right: cancel a wrong handover, reopen an accepted line, count the box.
// Nothing is deleted; each needs a reason.

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { canDecideCash, type PcBoxCount } from "@/lib/petty-cash-box";
import { canHandleCash, type PcSlip, type PcSlipLine } from "@/lib/petty-cash-slips";
import { formatCurrency, formatDate } from "@/lib/utils";
import { send, type SlipViewer } from "./shared";

const say = (e: unknown) => toast.error(e instanceof Error ? e.message : "Something went wrong");

/** A button that asks why, then does it. */
function WithReason({ label, title, description, confirm, placeholder, url, method, body, done, onChanged }: {
  label: string; title: string; description: string; confirm: string; placeholder: string;
  url: string; method: "PATCH" | "POST"; body: object; done: string; onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await send(url, method, { ...body, reason: reason.trim() });
      toast.success(done);
      setOpen(false);
      onChanged();
    } catch (e) { say(e); }
    finally { setBusy(false); }
  };
  return (
    <>
      <Button size="sm" variant="ghost" className="h-7 text-xs text-red-600" onClick={() => { setReason(""); setOpen(true); }}>{label}</Button>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={placeholder} aria-label="Reason" />
          <Button variant="destructive" disabled={busy || reason.trim().length < 3} onClick={go}>{confirm}</Button>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function CancelHandover({ slip, viewer, onChanged }: { slip: PcSlip; viewer: SlipViewer; onChanged: () => void }) {
  if (slip.kind !== "cash" || !canHandleCash(viewer.role) || slip.person_id === viewer.id) return null;
  if (slip.status !== "with_person" && slip.status !== "sent") return null;
  if (slip.lines.some((l) => l.status === "accepted")) {
    return <p className="text-xs text-muted-foreground">Given by mistake? Reopen its accepted lines under Accounted first, then it can be cancelled.</p>;
  }
  return (
    <div className="flex justify-end">
      <WithReason
        label="Given by mistake? Cancel it"
        title={`Cancel ${slip.slip_number}`}
        description={slip.method === "cash"
          ? `${formatCurrency(slip.amount)} goes back into the box figure. Use this only if ${slip.person_name} does not have the money.`
          : `This does not reverse the transfer. Cancel only if the ${formatCurrency(slip.amount)} did not go out, or you have got it back.`}
        confirm="Cancel this handover" placeholder="e.g. Recorded twice"
        url={`/api/petty-cash/slips/${slip.id}`} method="PATCH" body={{ action: "cancel_given" }}
        done="Cancelled." onChanged={onChanged}
      />
    </div>
  );
}

export function ReopenLine({ slip, line, viewer, onChanged }: {
  slip: Pick<PcSlip, "id" | "kind" | "person_id" | "paid_back_at">; line: Pick<PcSlipLine, "id" | "description" | "voucher_no">;
  viewer: SlipViewer; onChanged: () => void;
}) {
  if (!canHandleCash(viewer.role) || slip.person_id === viewer.id) return null;
  if (slip.kind === "box" || line.voucher_no || slip.paid_back_at) return null;
  return (
    <WithReason
      label="Reopen"
      title="Reopen this line"
      description={`"${line.description}" goes back to To check, where you can choose another head or send it back.`}
      confirm="Reopen" placeholder="e.g. Wrong accounting head"
      url={`/api/petty-cash/slips/${slip.id}/lines/${line.id}/reopen`} method="POST" body={{}}
      done="Reopened. It is under To check." onChanged={onChanged}
    />
  );
}

export function BoxCount({ viewer, balance, last, onChanged }: {
  viewer: SlipViewer; balance: number; last: PcBoxCount | null; onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [counted, setCounted] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  if (!canHandleCash(viewer.role)) return null;
  const waiting = last?.status === "waiting" ? last : null;
  const difference = counted === "" ? 0 : Math.round((Number(counted) - balance) * 100) / 100;
  const isAdmin = viewer.role === "admin";

  const act = async (url: string, method: "PATCH" | "POST", body: object, done: string) => {
    setBusy(true);
    try {
      await send(url, method, body);
      toast.success(done);
      setOpen(false);
      onChanged();
    } catch (e) { say(e); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Button size="sm" variant="outline" disabled={!!waiting} onClick={() => { setCounted(""); setReason(""); setOpen(true); }}>Count the box</Button>
        {last?.status === "matched" && <span>Matched on {formatDate(last.created_at)}</span>}
        {last?.status === "rejected" && <span className="text-red-700">Last count was not approved: {last.decision_note}</span>}
      </div>
      {waiting && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border-l-4 border-l-amber-500 bg-amber-50 px-3 py-2 text-sm">
          <div>
            <p className="font-medium">Count differs — waiting for admin</p>
            <p>{waiting.counted_by_name} counted {formatCurrency(waiting.counted)}; records showed {formatCurrency(waiting.expected)}. {waiting.reason}</p>
          </div>
          {canDecideCash(viewer.role) && (
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => act(`/api/petty-cash/box/count/${waiting.id}`, "PATCH", { action: "approve" }, "Box figure updated.")}>Approve</Button>
              <Button size="sm" variant="outline" className="text-red-600" disabled={busy}
                onClick={() => { const note = window.prompt("Why not?")?.trim(); if (note) act(`/api/petty-cash/box/count/${waiting.id}`, "PATCH", { action: "reject", note }, "Rejected."); }}>
                Reject
              </Button>
            </div>
          )}
        </div>
      )}
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Count the box</DialogTitle>
            <DialogDescription>Count the notes and coins, and type the total. Records show {formatCurrency(balance)}.</DialogDescription>
          </DialogHeader>
          <Input type="number" min="0" value={counted} onChange={(e) => setCounted(e.target.value)} placeholder="What you counted (₹)" aria-label="What you counted" />
          {difference !== 0 && (
            <>
              <p className="text-sm text-amber-700">
                {formatCurrency(Math.abs(difference))} {difference < 0 ? "short" : "extra"}.
                {isAdmin ? " The box figure changes as soon as you save." : " An admin must approve before the box figure changes."}
              </p>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why does it differ?" aria-label="Why does it differ" />
            </>
          )}
          <Button disabled={busy || counted === "" || (difference !== 0 && reason.trim().length < 3)}
            onClick={() => act("/api/petty-cash/box/count", "POST", { counted: Number(counted), reason: reason.trim() || undefined },
              difference === 0 ? "The box matches." : isAdmin ? "Box figure updated." : "Sent to admin.")}>
            {difference === 0 || isAdmin ? "Save count" : "Send to admin"}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
