"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useFetch } from "@/hooks/use-fetch";
import {
  PC_BOX_METHOD_LABELS, PC_BOX_STATUS_COLORS, PC_BOX_STATUS_LABELS, canDecideCash, canRequestCash, isBoxRequestOpen,
  type PcBoxRequest, type PcBoxResponse,
} from "@/lib/petty-cash-box";
import { formatCurrency, formatDate } from "@/lib/utils";
import { send, type SlipViewer } from "./shared";
import { BoxCount } from "./corrections";

export function useCashBox() {
  return useFetch<PcBoxResponse | null>("/api/petty-cash/box", { select: (json) => json as unknown as PcBoxResponse });
}

/** One request, coloured by where it stands. `children` are its buttons. */
export function BoxRequestRow({ r, children }: { r: PcBoxRequest; children?: React.ReactNode }) {
  return (
    <div className={`flex flex-wrap items-center justify-between gap-2 rounded-md border-l-4 px-3 py-2 text-sm ${PC_BOX_STATUS_COLORS[r.status]}`}>
      <div>
        <p className="font-medium">Cash box top-up · {r.request_number} · {formatCurrency(r.amount)}</p>
        <p>{r.reason}</p>
        <p className="text-xs text-muted-foreground">
          {PC_BOX_STATUS_LABELS[r.status]} · asked by {r.requested_by_name} on {formatDate(r.created_at)}
          {r.decided_by_name ? ` · ${r.status === "rejected" ? "rejected" : "approved"} by ${r.decided_by_name}` : ""}
          {r.status === "rejected" && r.decision_note ? `: ${r.decision_note}` : ""}
          {r.method ? ` · ${PC_BOX_METHOD_LABELS[r.method]}, ref ${r.reference}` : ""}
        </p>
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** Cash in hand with Accounts, and asking for more. `version` changes whenever the slips are re-read. */
export function BoxCard({ viewer, version }: { viewer: SlipViewer; version: unknown }) {
  const { data, error, refetch } = useCashBox();
  const [asking, setAsking] = useState(false);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState(false);
  // Handing over or taking back cash changes the box too.
  useEffect(() => { refetch(); }, [version, refetch]);

  if (error) return <p className="text-sm text-red-600">Could not load the cash box: {error}</p>;
  if (!data) return <div className="h-28 animate-pulse rounded-lg bg-muted" />;
  const current = data.requests.find((r) => isBoxRequestOpen(r.status));
  // A rejection stays visible until a newer request is made.
  const shown = current ?? (data.requests[0]?.status === "rejected" ? data.requests[0] : null);

  const act = async (url: string, method: string, body: object, done: string) => {
    setBusy(true);
    try {
      await send(url, method, body);
      toast.success(done);
      setAsking(false); setAmount(""); setReason("");
      refetch();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Something went wrong"); }
    finally { setBusy(false); }
  };

  return (
    <Card><CardContent className="pt-6 space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Cash in box <span className="font-normal text-muted-foreground">— notes you can count</span></p>
          <p className={`text-3xl font-bold ${data.balance < 0 ? "text-red-600" : ""}`}>{formatCurrency(data.balance)}</p>
        </div>
        {canRequestCash(viewer.role) && (
          <Button disabled={!!current} onClick={() => setAsking(true)}><Plus className="h-4 w-4 mr-1" />Request cash</Button>
        )}
      </div>
      <BoxCount viewer={viewer} balance={data.balance} last={data.lastCount} onChanged={refetch} />
      {data.balance < 0 && (
        <p className="text-sm text-red-700">More cash has been recorded going out than the box held. Count the box, and request cash if it is short.</p>
      )}
      {current && canRequestCash(viewer.role) && <p className="text-xs text-muted-foreground">One request at a time. Finish or cancel this one first.</p>}
      {shown && (
        <BoxRequestRow r={shown}>
          {shown.status === "waiting" && canDecideCash(viewer.role) && <Button size="sm" asChild><Link href="/approvals">Decide in Approvals</Link></Button>}
          {shown.status === "approved" && <Button size="sm" asChild><Link href="/accounting?tab=vendor-payments">Pay it in Acc Payables</Link></Button>}
          {isBoxRequestOpen(shown.status) && (
            <Button size="sm" variant="ghost" disabled={busy}
              onClick={() => window.confirm("Cancel this request?") && act(`/api/petty-cash/box/${shown.id}`, "PATCH", { action: "cancel" }, "Cancelled.")}>
              Cancel request
            </Button>
          )}
        </BoxRequestRow>
      )}
      <button type="button" className="text-xs font-medium underline" aria-expanded={history} onClick={() => setHistory(!history)}>
        {history ? "Hide box history" : "Show box history"}
      </button>
      {history && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1">What</th><th className="text-right">In / out</th><th className="text-right">Balance</th></tr></thead>
            <tbody>
              {data.entries.map((e) => (
                <tr key={e.seq} className="border-t">
                  <td className="py-1.5 pr-2">{e.description}<span className="block text-xs text-muted-foreground">{formatDate(e.created_at)}</span></td>
                  <td className="text-right whitespace-nowrap">{e.amount > 0 ? "+" : "−"}{formatCurrency(Math.abs(e.amount))}</td>
                  <td className="text-right font-medium whitespace-nowrap">{formatCurrency(e.balance_after)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Dialog open={asking} onOpenChange={(o) => !busy && setAsking(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Request cash for the box</DialogTitle>
            <DialogDescription>An admin approves it, then you pay it from Acc Payables. The box goes up only then.</DialogDescription>
          </DialogHeader>
          <Input type="number" min="1" placeholder="Amount (₹)" aria-label="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <Input placeholder="Why it is needed" aria-label="Why it is needed" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button disabled={busy || !(Number(amount) > 0) || reason.trim().length < 3}
            onClick={() => act("/api/petty-cash/box", "POST", { amount: Number(amount), reason: reason.trim() }, "Sent to admin.")}>
            Send to admin
          </Button>
        </DialogContent>
      </Dialog>
    </CardContent></Card>
  );
}
