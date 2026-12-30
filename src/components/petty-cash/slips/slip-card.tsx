"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { canEditLines, isOpen, type PcSlip } from "@/lib/petty-cash-slips";
import { formatCurrency } from "@/lib/utils";
import { AddLineForm } from "./add-line-form";
import { SlipLines, SlipProgress, SlipStatusChips, send, slipSubtitle, type SlipViewer } from "./shared";

/** One slip with everything that can be done to its lines. Used by the person and by Accounts on their behalf. */
export function SlipCard({
  slip, viewer, today, onChanged, mine,
}: { slip: PcSlip; viewer: SlipViewer; today: string; onChanged: () => void; mine?: boolean }) {
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const editable = canEditLines(viewer.role, viewer.id, slip).ok;
  const unsent = slip.lines.filter((l) => l.status === "draft" || l.status === "sent_back");

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await fn(); toast.success(done); onChanged(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Something went wrong"); }
    finally { setBusy(false); }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base">{formatCurrency(slip.amount)} · {slip.purpose}</CardTitle>
            <p className="text-xs text-muted-foreground mt-1">{slipSubtitle(slip)}</p>
            {slip.decision_note && <p className="text-xs text-muted-foreground">Admin note: {slip.decision_note}</p>}
          </div>
          <SlipStatusChips slip={slip} today={today} />
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {mine && isOpen(slip) && !slip.confirmed_at && (
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-amber-50 text-amber-800 text-sm px-3 py-2">
            {slip.method === "cash" ? "Did you get this cash?" : "Did this money reach your account?"}
            <Button size="sm" disabled={busy}
              onClick={() => run(() => send(`/api/petty-cash/slips/${slip.id}`, "PATCH", { action: "confirm" }), "Thank you, recorded.")}>
              Yes, I received {formatCurrency(slip.amount)}
            </Button>
          </div>
        )}
        {(isOpen(slip) || slip.status === "cleared") && <SlipProgress slip={slip} today={today} you={mine} />}
        {(isOpen(slip) || slip.lines.length > 0) && <SlipLines slip={slip} viewer={viewer} onChanged={onChanged} />}
        {editable && (adding ? (
          <AddLineForm slip={slip} onDone={() => { setAdding(false); onChanged(); }} onClose={() => setAdding(false)} />
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setAdding(true)}>+ Add what was spent or returned</Button>
            {unsent.length > 0 && (
              <Button size="sm" disabled={busy}
                onClick={() => run(() => send(`/api/petty-cash/slips/${slip.id}/send`, "POST"), "Sent to Accounts.")}>
                Send {unsent.length} line{unsent.length === 1 ? "" : "s"} to Accounts
              </Button>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
