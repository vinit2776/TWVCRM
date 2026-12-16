"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Loader2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatCurrency } from "@/lib/utils";
import { emitApprovalChanged } from "@/lib/approval-events";
import type { WaitingItem } from "@/lib/waiting-for-me-types";
import { askedOn, headline, sendDecision } from "./approval-parts";
import {
  CLEAN_UP_MIN_REASON,
  cleanUpBody,
  kindSummary,
  splitForCleanUp,
} from "@/lib/approvals-clean-up";

/** How many requests go out at once: enough to be quick, few enough not to flood the server. */
const AT_ONCE = 4;

type Failure = { item: WaitingItem; error: string };

/**
 * Reject many old requests at once with one shared reason. Each item is
 * rejected through its own reject request (the same one its Reject button
 * sends), so every route still checks the role and writes its own audit row.
 * Kinds with no plain reject are listed to open one by one.
 */
export function CleanUpOldDialog({
  items,
  open,
  onOpenChange,
}: {
  items: WaitingItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { closable, manual } = useMemo(() => splitForCleanUp(items), [items]);
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState("");
  const [step, setStep] = useState<"pick" | "confirm" | "done">("pick");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [failures, setFailures] = useState<Failure[]>([]);
  const [doneCount, setDoneCount] = useState(0);

  const chosen = closable.filter((i) => !unticked.has(i.id));
  // Whole rupees: a headline total, and paise from AMC splits read as noise here.
  const total = Math.round(chosen.reduce((s, i) => s + (i.amount ?? 0), 0));
  const noReasonKinds = [...new Set(chosen.filter((i) => i.decision!.reject!.reasonKeys.length === 0).map((i) => i.label))];
  const reasonOk = reason.trim().length >= CLEAN_UP_MIN_REASON;

  function reset() {
    setUnticked(new Set());
    setReason("");
    setStep("pick");
    setProgress(0);
    setFailures([]);
    setDoneCount(0);
  }

  function close(next: boolean) {
    if (busy) return;
    onOpenChange(next);
    if (!next) reset();
  }

  async function run() {
    const text = reason.trim();
    setBusy(true);
    setProgress(0);
    const failed: Failure[] = [];
    const queue = [...chosen];
    async function worker() {
      for (let item = queue.shift(); item; item = queue.shift()) {
        const r = item.decision!.reject!;
        const err = await sendDecision(r.request, cleanUpBody(r.reasonKeys, text));
        if (err) failed.push({ item, error: err });
        setProgress((p) => p + 1);
      }
    }
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, worker));
    setBusy(false);
    const ok = chosen.length - failed.length;
    if (ok) toast.success(`${ok} old request${ok === 1 ? "" : "s"} rejected`);
    if (failed.length) toast.error(`${failed.length} could not be rejected. Open them to see why.`);
    setDoneCount(ok);
    setFailures(failed);
    setStep("done");
    emitApprovalChanged();
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Clean up old requests</DialogTitle>
          <DialogDescription>
            Reject requests that waited more than 60 days, all with one reason. Untick any you still want to decide yourself.
          </DialogDescription>
        </DialogHeader>

        {step === "pick" && (
          <div className="space-y-4">
            {closable.length > 0 ? (
              <div>
                <div className="mb-1 flex items-center justify-between text-xs">
                  <span className="font-semibold">Will be rejected · {chosen.length} of {closable.length}</span>
                  <button
                    type="button"
                    className="text-primary hover:underline"
                    onClick={() => setUnticked(chosen.length === closable.length ? new Set(closable.map((i) => i.id)) : new Set())}
                  >
                    {chosen.length === closable.length ? "Untick all" : "Tick all"}
                  </button>
                </div>
                <ul className="max-h-72 overflow-y-auto rounded-md border text-[13px]">
                  {closable.map((i) => (
                    <li key={i.id} className="flex items-center gap-2 border-b px-2.5 py-1.5 last:border-0">
                      <Checkbox
                        checked={!unticked.has(i.id)}
                        onCheckedChange={(c) =>
                          setUnticked((prev) => {
                            const next = new Set(prev);
                            if (c) next.delete(i.id); else next.add(i.id);
                            return next;
                          })
                        }
                        aria-label={`Include ${i.title}`}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{headline(i)}</p>
                        <p className="truncate text-xs text-muted-foreground">
                          {i.label} · {i.requested_by ?? "—"} · {askedOn(i.created_at).date}
                        </p>
                      </div>
                      {i.amount != null && <span className="shrink-0 tabular-nums">{formatCurrency(i.amount)}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">None of these can be rejected from here.</p>
            )}

            {manual.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-semibold">
                  Open individually · {manual.length}
                  <span className="font-normal text-muted-foreground"> — these can&apos;t be rejected from the list, so open each one to close it</span>
                </p>
                <ul className="max-h-40 overflow-y-auto rounded-md border bg-slate-50 text-[13px]">
                  {manual.map((i) => (
                    <li key={i.id} className="flex items-center justify-between gap-2 border-b px-2.5 py-1.5 last:border-0">
                      <span className="min-w-0 truncate">
                        <span className="text-muted-foreground">{i.label} · </span>{headline(i)}
                      </span>
                      <Link href={i.link} className="shrink-0 text-xs font-semibold text-primary hover:underline">Open →</Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {closable.length > 0 && (
              <div className="space-y-1">
                <label htmlFor="cleanup-reason" className="text-xs font-semibold">Reason, saved on every one</label>
                <Textarea
                  id="cleanup-reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Over 60 days old; handled offline or no longer needed"
                  rows={2}
                />
                {!reasonOk && (
                  <p className="text-[11px] text-muted-foreground">At least {CLEAN_UP_MIN_REASON} characters.</p>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => close(false)}>Cancel</Button>
              {closable.length > 0 && (
                <Button variant="destructive" disabled={chosen.length === 0 || !reasonOk} onClick={() => setStep("confirm")}>
                  Next
                </Button>
              )}
            </div>
          </div>
        )}

        {step === "confirm" && (
          <div className="space-y-4">
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-900">
              <p className="font-semibold">
                Reject {chosen.length} request{chosen.length === 1 ? "" : "s"}{total > 0 ? ` · ${formatCurrency(total)}` : ""}
              </p>
              <p className="mt-0.5 text-[13px]">{kindSummary(chosen)}.</p>
              <p className="mt-1.5 text-[13px]">Reason: &ldquo;{reason.trim()}&rdquo;</p>
              {noReasonKinds.length > 0 && (
                <p className="mt-1 text-xs">The reason isn&apos;t saved on {noReasonKinds.join(", ")}: their reject takes no reason.</p>
              )}
              <p className="mt-1.5 text-xs">Each requester sees this as a normal rejection. It can&apos;t be undone from here.</p>
            </div>
            {busy && (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> {progress} of {chosen.length} done…
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={busy} onClick={() => setStep("pick")}>Back</Button>
              <Button variant="destructive" disabled={busy} onClick={run}>
                {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <XCircle className="mr-1 h-4 w-4" />}
                Reject {chosen.length}
              </Button>
            </div>
          </div>
        )}

        {step === "done" && (
          <div className="space-y-4">
            <p className="text-sm">
              <b>{doneCount}</b> rejected.
              {failures.length > 0 && <> <b className="text-red-700">{failures.length}</b> could not be — open each to see why and close it there.</>}
            </p>
            {failures.length > 0 && (
              <ul className="max-h-60 overflow-y-auto rounded-md border text-[13px]">
                {failures.map(({ item, error }) => (
                  <li key={item.id} className="flex items-center justify-between gap-2 border-b px-2.5 py-1.5 last:border-0">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{item.label} · {headline(item)}</p>
                      <p className="truncate text-xs text-red-700">{error}</p>
                    </div>
                    <Link href={item.link} className="shrink-0 text-xs font-semibold text-primary hover:underline">Open →</Link>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex justify-end">
              <Button onClick={() => close(false)}>Done</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
