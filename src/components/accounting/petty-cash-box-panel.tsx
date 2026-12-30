"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { BoxRequestRow, useCashBox } from "@/components/petty-cash/slips/box";
import { PayBacks } from "@/components/petty-cash/slips/checking";
import { send, useSlips } from "@/components/petty-cash/slips/shared";
import { PC_BOX_METHODS, PC_BOX_METHOD_LABELS, type PcBoxMethod, type PcBoxRequest } from "@/lib/petty-cash-box";
import { canHandleCash } from "@/lib/petty-cash-slips";
import { formatCurrency } from "@/lib/utils";

/** Cash box top-ups and money owed back to staff, paid from Acc Payables like everything else. */
export function PettyCashBoxPanel({ role }: { role: string | null }) {
  if (!role || !canHandleCash(role)) return null;
  return <Panel />;
}

function Panel() {
  const box = useCashBox();
  const slips = useSlips("all");
  const [target, setTarget] = useState<PcBoxRequest | null>(null);
  const [method, setMethod] = useState<PcBoxMethod>("cash_withdrawal");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);

  if (!box.data?.enabled || !slips.data?.enabled) return null;
  const toPay = box.data.requests.filter((r) => r.status === "approved");
  const paid = box.data.requests.filter((r) => r.status === "paid").slice(0, 3);
  const owed = slips.data.slips.some((s) => s.status === "to_repay");
  if (!toPay.length && !paid.length && !owed) return null;
  const reload = () => { box.refetch(); slips.refetch(); };

  const pay = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await send(`/api/petty-cash/box/${target.id}`, "PATCH", { action: "pay", method, reference: reference.trim() });
      toast.success(`Paid. ${formatCurrency(target.amount)} added to the cash box.`);
      setTarget(null); setReference("");
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not confirm the payment"); }
    finally { setBusy(false); reload(); }
  };

  return (
    <Card className="mb-4 p-4 space-y-3" data-testid="petty-cash-box-panel">
      <div className="text-sm font-semibold">
        Petty cash box <span className="font-normal text-muted-foreground">· cash in box now {formatCurrency(box.data.balance)}</span>
      </div>
      {toPay.map((r) => (
        <BoxRequestRow key={r.id} r={r}>
          <Button size="sm" onClick={() => { setTarget(r); setReference(""); }}>Pay &amp; confirm…</Button>
        </BoxRequestRow>
      ))}
      {owed && (
        <div>
          <p className="mb-1 text-xs font-medium text-muted-foreground">Pay back to staff</p>
          <PayBacks data={slips.data} onChanged={reload} />
        </div>
      )}
      {paid.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">Recently paid into the box</p>
          {paid.map((r) => <BoxRequestRow key={r.id} r={r} />)}
        </div>
      )}
      <Dialog open={!!target} onOpenChange={(o) => !o && !busy && setTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Pay {formatCurrency(target?.amount ?? 0)} into the cash box</DialogTitle>
            <DialogDescription>Draw the money first. The box goes up as soon as you confirm.</DialogDescription>
          </DialogHeader>
          <select aria-label="Method" className="h-9 rounded-md border bg-background px-2 text-sm" value={method} onChange={(e) => setMethod(e.target.value as PcBoxMethod)}>
            {PC_BOX_METHODS.map((m) => <option key={m} value={m}>{PC_BOX_METHOD_LABELS[m]}</option>)}
          </select>
          <Input placeholder="Payment reference (cheque or slip number)" aria-label="Payment reference" value={reference} onChange={(e) => setReference(e.target.value)} />
          <Button disabled={busy || reference.trim().length < 3} onClick={pay}>Pay &amp; confirm</Button>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
