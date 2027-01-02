"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { slipLifecycle } from "@/lib/petty-cash-lifecycle";
import { PC_SLIP_METHOD_LABELS, canEditLines, canHandleCash, isOpen, needsReceiptConfirm, type PcSlip } from "@/lib/petty-cash-slips";
import { cn, formatCurrency, formatDate } from "@/lib/utils";
import { unexplained } from "@/lib/petty-cash-ledger";
import { AddLineForm } from "./add-line-form";
import { SlipLifecycle } from "./lifecycle";
import { SlipLines, SlipProgress, SlipStatusChips, send, slipSubtitle, type SlipViewer } from "./shared";

/** One slip with everything that can be done to its lines. Used by the person and by Accounts on their behalf. */
export function SlipCard({
  slip, viewer, today, onChanged, mine,
}: { slip: PcSlip; viewer: SlipViewer; today: string; onChanged: () => void; mine?: boolean }) {
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const editable = canEditLines(viewer.role, viewer.id, slip).ok;
  const confirmFirst = needsReceiptConfirm(slip, viewer.id);
  // Someone reading their own slip sees the staff steps, even if they also work the cash desk.
  const life = slipLifecycle(slip, !mine && canHandleCash(viewer.role) && slip.person_id !== viewer.id, today);
  const unsent = slip.lines.filter((l) => l.status === "draft");

  // The Submit bar sits at the bottom of the screen, so it sticks only once the steps are in the
  // upper half (or above it) and it cannot cover them.
  const stepsEnd = useRef<HTMLDivElement>(null);
  const [pastSteps, setPastSteps] = useState(false);
  useEffect(() => {
    const check = () => setPastSteps((stepsEnd.current?.getBoundingClientRect().top ?? Infinity) < window.innerHeight / 2);
    check();
    // Capture, because the page may scroll inside a container rather than the window.
    window.addEventListener("scroll", check, { capture: true, passive: true });
    window.addEventListener("resize", check);
    return () => {
      window.removeEventListener("scroll", check, { capture: true });
      window.removeEventListener("resize", check);
    };
  }, []);

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await fn(); toast.success(done); onChanged(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Something went wrong"); }
    finally { setBusy(false); }
  };

  const confirmButton = (
    <Button size="sm" disabled={busy}
      onClick={() => run(() => send(`/api/petty-cash/slips/${slip.id}`, "PATCH", { action: "confirm" }), "Thank you, recorded.")}>
      Yes, I received {formatCurrency(slip.amount)}
    </Button>
  );

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base">{slip.kind === "claim" ? "Claim" : formatCurrency(slip.amount)} · {slip.purpose}</CardTitle>
            <p className="text-xs text-muted-foreground mt-1">{slipSubtitle(slip)}</p>
            {slip.decision_note && <p className="text-xs text-muted-foreground">Admin note: {slip.decision_note}</p>}
          </div>
          <SlipStatusChips slip={slip} today={today} />
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {life && <SlipLifecycle life={life} action={life.confirmNow && confirmButton} />}
        <div ref={stepsEnd} aria-hidden className="!mt-0" />
        {!life?.confirmNow && mine && isOpen(slip) && slip.kind === "cash" && !slip.confirmed_at && (
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-amber-50 text-amber-800 text-sm px-3 py-2">
            {slip.method === "cash" ? "Did you get this cash?" : "Did this money reach your account?"}
            {confirmButton}
          </div>
        )}
        {(isOpen(slip) || slip.status === "cleared" || slip.status === "to_repay") && <SlipProgress slip={slip} today={today} you={mine} />}
        {slip.paid_back_at && (
          <p className="text-xs text-muted-foreground">
            {formatCurrency(slip.payback_amount ?? 0)} paid back on {formatDate(slip.paid_back_at)}
            {slip.payback_method ? ` by ${PC_SLIP_METHOD_LABELS[slip.payback_method]}` : ""}{slip.payback_reference ? `, ref ${slip.payback_reference}` : ""}
          </p>
        )}
        {(isOpen(slip) || slip.lines.length > 0) && <SlipLines slip={slip} viewer={viewer} onChanged={onChanged} />}
        {editable && (adding ? (
          <AddLineForm slip={slip} canReturn={unexplained(slip) > 0} confirmFirst={confirmFirst} onDone={() => { setAdding(false); onChanged(); }} onClose={() => setAdding(false)} />
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
              {slip.kind === "claim" ? "+ Add what was paid for" : "+ Add what was spent or returned"}
            </Button>
            {slip.kind === "claim" && !slip.lines.some((l) => l.status !== "draft") && (
              <Button size="sm" variant="ghost" disabled={busy}
                onClick={() => window.confirm("Cancel this claim?") && run(() => send(`/api/petty-cash/slips/${slip.id}`, "PATCH", { action: "cancel" }), "Claim cancelled.")}>
                Cancel claim
              </Button>
            )}
          </div>
        ))}
        {/* Follows the reader down a long slip: adding an item does not submit it. */}
        {editable && !adding && unsent.length > 0 && (
          <div className={cn("rounded-md border-2 border-orange-500 bg-orange-50 p-3 space-y-2", pastSteps && "sticky bottom-0 z-10 shadow-md")}>
            <p className="text-sm text-orange-900">
              <strong>Not sent.</strong> Accounts will not check {unsent.length === 1 ? "this item" : "these items"} until {mine ? "you press" : "someone presses"} Submit.
              {confirmFirst && ` Submitting also confirms you received ${formatCurrency(slip.amount)}. If you did not, do not submit: tell Accounts.`}
            </p>
            <Button className="w-full h-auto whitespace-normal py-2" disabled={busy}
              onClick={() => run(() => send(`/api/petty-cash/slips/${slip.id}/send`, "POST", { received: confirmFirst }), "Submitted to Accounts.")}>
              {confirmFirst ? `Yes, I received ${formatCurrency(slip.amount)} · submit` : "Submit"}{" "}
              {unsent.length} item{unsent.length === 1 ? "" : "s"} ({formatCurrency(unsent.reduce((t, l) => t + l.amount, 0))}) to Accounts
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
