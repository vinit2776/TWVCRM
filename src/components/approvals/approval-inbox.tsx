"use client";

import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { formatCurrency } from "@/lib/utils";
import { emitApprovalChanged } from "@/lib/approval-events";
import { computeBatchDate, formatBatchDate, type PaymentBatchType } from "@/lib/payment-batch";
import { PAYMENT_BATCH_TYPES, PAYMENT_BATCH_TYPE_LABELS } from "@/lib/constants";
import {
  PRIORITY_LABELS,
  canDecideFromList,
  type ApprovalPriority,
  type WaitingItem,
} from "@/lib/waiting-for-me-types";
import {
  DecisionBar,
  Facts,
  KindPill,
  Lines,
  NoReasonNote,
  PriorityPill,
  Warning,
  askedOn,
  dueLabel,
  headline,
  reference,
  sendDecision,
} from "./approval-parts";
import { ExpiryPill, PinControl } from "./expiry-parts";
import { CopyLinkButton } from "./copy-link-button";

export interface PrioritisedGroup {
  priority: ApprovalPriority;
  items: WaitingItem[];
}

/**
 * Desk layout: a short list on the left (grouped by priority) and the full
 * request on the right, like an email inbox. j/k move through the list.
 * Vendor bills can be ticked and approved together into one pay batch.
 */
export function ApprovalInbox({
  groups,
  showOld,
  onShowOld,
  onCleanUp,
  initialId,
}: {
  groups: PrioritisedGroup[];
  showOld: boolean;
  onShowOld: () => void;
  /** Set for admins: opens "Clean up…" on the over-60-days group. */
  onCleanUp?: () => void;
  /** The request a shared link points at: selected when the list opens. */
  initialId?: string | null;
}) {
  const visible = useMemo(
    () => groups.flatMap((g) => (g.priority === "old" && !showOld ? [] : g.items)),
    [groups, showOld],
  );
  // Remember the position too: after an item is decided and drops off, the one that took its place is selected.
  const [sel, setSel] = useState<{ id: string | null; index: number }>({ id: initialId ?? null, index: 0 });
  useEffect(() => {
    if (initialId) document.getElementById(`inbox-${initialId}`)?.scrollIntoView({ block: "nearest" });
  }, [initialId]);
  const selected = visible.find((i) => i.id === sel.id) ?? visible[Math.min(sel.index, visible.length - 1)] ?? null;
  const select = (id: string) => setSel({ id, index: Math.max(0, visible.findIndex((i) => i.id === id)) });

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      // j/k only: the arrow keys keep scrolling the page.
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const down = e.key === "j";
      const up = e.key === "k";
      if (!down && !up) return;
      e.preventDefault();
      const idx = selected ? visible.findIndex((i) => i.id === selected.id) : -1;
      const next = visible[Math.max(0, Math.min(visible.length - 1, idx + (down ? 1 : -1)))];
      if (next) {
        setSel({ id: next.id, index: visible.indexOf(next) });
        document.getElementById(`inbox-${next.id}`)?.scrollIntoView({ block: "nearest" });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, visible]);

  // Bulk vendor bills
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [batch, setBatch] = useState<PaymentBatchType | "">("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const tickedItems = visible.filter((i) => ticked.has(i.id));
  const tickable = (i: WaitingItem) => i.decision?.pick === "payment_batch" && canDecideFromList(i);

  async function approveTicked() {
    if (!batch || tickedItems.length === 0) return;
    setBulkBusy(true);
    const results = await Promise.all(tickedItems.map((i) => sendDecision(i.decision!.approve, { batch_type: batch })));
    setBulkBusy(false);
    const failed = results.filter(Boolean).length;
    const ok = results.length - failed;
    if (ok) toast.success(`${ok} bill${ok === 1 ? "" : "s"} approved`);
    if (failed) toast.error(`${failed} could not be approved. Open them to see why.`);
    setTicked(new Set());
    emitApprovalChanged();
  }

  return (
    <div className="grid min-h-[620px] grid-cols-[minmax(320px,400px)_1fr] overflow-hidden rounded-xl border bg-card">
      <div className="max-h-[calc(100vh-220px)] overflow-y-auto border-r">
        {tickedItems.length > 0 && (
          <div className="sticky top-0 z-10 space-y-2 border-b bg-slate-900 px-3 py-2.5 text-white">
            <p className="text-xs">
              <b>{tickedItems.length} bill{tickedItems.length === 1 ? "" : "s"}</b> ·{" "}
              {formatCurrency(tickedItems.reduce((s, i) => s + (i.amount ?? 0), 0))}. Pay in:
            </p>
            <div className="flex flex-wrap gap-1.5">
              {PAYMENT_BATCH_TYPES.map((bt) => (
                <button
                  key={bt}
                  type="button"
                  onClick={() => setBatch(bt)}
                  className={`rounded-md border px-2 py-1 text-[11px] ${batch === bt ? "border-emerald-400 bg-emerald-500/20 font-semibold" : "border-slate-600"}`}
                >
                  {PAYMENT_BATCH_TYPE_LABELS[bt]} · {formatBatchDate(computeBatchDate(bt))}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <Button size="sm" className="h-7 bg-green-600 text-xs hover:bg-green-700" disabled={!batch || bulkBusy} onClick={approveTicked}>
                {bulkBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <><CheckCircle2 className="mr-1 h-3 w-3" />Approve {tickedItems.length}</>}
              </Button>
              <Button size="sm" variant="ghost" className="h-7 text-xs text-white hover:bg-slate-800 hover:text-white" onClick={() => setTicked(new Set())}>Clear</Button>
            </div>
          </div>
        )}
        {groups.map((g) => (
          <div key={g.priority}>
            <div className="flex items-center justify-between border-b bg-slate-50 px-3.5 py-2 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
              <span>{PRIORITY_LABELS[g.priority]} · {g.items.length}</span>
              {g.priority === "old" && (
                <span className="flex gap-3 normal-case tracking-normal">
                  {!showOld && (
                    <button type="button" onClick={onShowOld} className="text-primary hover:underline">Show</button>
                  )}
                  {onCleanUp && (
                    <button type="button" onClick={onCleanUp} className="text-primary hover:underline">Clean up…</button>
                  )}
                </span>
              )}
            </div>
            {(g.priority !== "old" || showOld) &&
              g.items.map((i) => {
                const sel = selected?.id === i.id;
                const due = dueLabel(i.due_date);
                return (
                  <div
                    key={i.id}
                    id={`inbox-${i.id}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => select(i.id)}
                    onKeyDown={(e) => { if (e.key === "Enter") select(i.id); }}
                    className={`flex cursor-pointer gap-2 border-b px-3.5 py-2.5 hover:bg-slate-50 ${sel ? "bg-teal-50 shadow-[inset_3px_0_0_hsl(var(--primary))]" : ""}`}
                  >
                    {tickable(i) && (
                      <Checkbox
                        className="mt-0.5"
                        checked={ticked.has(i.id)}
                        onClick={(e) => e.stopPropagation()}
                        onCheckedChange={(c) =>
                          setTicked((prev) => {
                            const next = new Set(prev);
                            if (c) next.add(i.id); else next.delete(i.id);
                            return next;
                          })
                        }
                        aria-label={`Tick ${i.title}`}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <p className={`truncate text-[13.5px] font-semibold ${i.purpose ? "" : "text-slate-600"}`}>{headline(i)}</p>
                        {i.amount != null && <span className="shrink-0 text-[13px] font-bold tabular-nums">{formatCurrency(i.amount)}</span>}
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <p className="min-w-0 truncate text-xs text-muted-foreground">
                          {due?.late && <span className="mr-1 font-semibold text-red-700">{due.text} ·</span>}
                          {i.label} · {i.requested_by ?? "—"} · {askedOn(i.created_at).date}
                        </p>
                        <ExpiryPill item={i} />
                      </div>
                    </div>
                  </div>
                );
              })}
          </div>
        ))}
      </div>

      <div className="flex min-w-0 flex-col p-5">
        {selected ? (
          <ApprovalDetail key={selected.id} item={selected} priority={groups.find((g) => g.items.includes(selected))?.priority ?? "routine"} />
        ) : (
          <p className="m-auto text-sm text-muted-foreground">Pick a request on the left.</p>
        )}
      </div>
    </div>
  );
}

function ApprovalDetail({ item, priority }: { item: WaitingItem; priority: ApprovalPriority }) {
  const due = dueLabel(item.due_date);
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <KindPill label={item.label} />
        <PriorityPill p={priority} />
        <ExpiryPill item={item} />
        {due && <span className={`text-xs font-semibold ${due.late ? "text-red-700" : "text-muted-foreground"}`}>{due.text}</span>}
      </div>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold leading-snug">{headline(item)}</h2>
          <p className="font-mono text-xs text-muted-foreground">{reference(item)}</p>
        </div>
        {item.amount != null && <p className="shrink-0 text-xl font-bold tabular-nums">{formatCurrency(item.amount)}</p>}
      </div>

      <Facts item={item} />

      {!item.purpose && (
        <p className="text-[12.5px] text-muted-foreground">
          <span className="font-semibold text-foreground">Why:</span> the requester didn&apos;t give a reason.
        </p>
      )}

      {(item.lines?.length ?? 0) > 0 && (
        <div>
          <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">What</p>
          <Lines item={item} />
        </div>
      )}

      <Warning item={item} />
      <NoReasonNote item={item} />

      <div className="mt-auto space-y-2 border-t pt-4">
        <DecisionBar item={item} />
        <div className="flex flex-wrap items-center gap-1">
          <CopyLinkButton item={item} />
          <PinControl item={item} />
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">Press j / k to move down / up the list</p>
    </div>
  );
}
