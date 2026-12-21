"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Loader2, PauseCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatCurrency } from "@/lib/utils";
import { emitApprovalChanged } from "@/lib/approval-events";
import type { WaitingItem } from "@/lib/waiting-for-me-types";
import { dueLabel, sendDecision } from "./approval-parts";
import { ExpiryPill, PinControl } from "./expiry-parts";

/**
 * Paused items, kept for reference below the approvals list. They are not
 * waiting for anyone, so they are grey, folded by default and never counted.
 * Lift hold sends the item back to the list; where the item allows it, Cancel
 * dismisses it for good (with a reason).
 */
export function OnHoldSection({ items }: { items: WaitingItem[] }) {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  return (
    <section className="rounded-xl border border-dashed bg-slate-50/60">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 px-4 py-3 text-left"
        aria-expanded={open}
      >
        {open ? <ChevronDown className="h-4 w-4 text-slate-500" /> : <ChevronRight className="h-4 w-4 text-slate-500" />}
        <PauseCircle className="h-4 w-4 text-slate-500" />
        <span className="text-sm font-semibold text-slate-700">On hold · {items.length}</span>
        <span className="text-xs text-muted-foreground">Paused, not waiting for approval and not counted above. Lift hold to bring one back, or cancel it for good.</span>
      </button>
      {open && (
        <div className="divide-y border-t">
          {items.map((i) => (
            <HeldRow key={i.id} item={i} />
          ))}
        </div>
      )}
    </section>
  );
}

function HeldRow({ item }: { item: WaitingItem }) {
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const due = dueLabel(item.due_date);
  const facts = (item.facts ?? []).map((f) => f.value).join(" · ");

  async function lift() {
    if (!item.lift_hold) return;
    setBusy(true);
    const err = await sendDecision(item.lift_hold);
    setBusy(false);
    if (err) return void toast.error(err);
    toast.success(`${item.title}: hold lifted, back in the list to approve`);
    emitApprovalChanged();
  }

  async function cancel() {
    const text = reason.trim();
    if (!item.cancel || !text) return;
    setBusy(true);
    const err = await sendDecision(item.cancel, { reason: text });
    setBusy(false);
    if (err) return void toast.error(err);
    toast.success(`${item.title}: cancelled for good`);
    setCancelling(false);
    setReason("");
    emitApprovalChanged();
  }

  return (
    <div className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3 text-slate-600">
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <Link href={item.link} className="truncate text-sm font-semibold text-slate-700 hover:underline">{item.title}</Link>
          {item.amount != null && <span className="shrink-0 text-sm font-semibold tabular-nums">{formatCurrency(item.amount)}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs">
            {facts}
            {due ? ` · ${due.text}` : ""}
          </p>
          <ExpiryPill item={item} />
        </div>
        <p className="mt-1 text-xs">
          <span className="font-semibold text-slate-700">Held because:</span> {item.purpose || "no reason recorded"}
        </p>
        {cancelling && (
          <div className="mt-2 space-y-2">
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Why cancel it for good? (required)"
              rows={2}
              className="text-xs"
              aria-label="Reason for cancelling"
            />
            <div className="flex items-center gap-2">
              <Button size="sm" variant="destructive" className="h-8 text-xs" disabled={busy || !reason.trim()} onClick={cancel}>
                {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : "Cancel for good"}
              </Button>
              <Button size="sm" variant="ghost" className="h-8 text-xs" disabled={busy} onClick={() => { setCancelling(false); setReason(""); }}>
                Keep on hold
              </Button>
              <span className="text-[11px] text-muted-foreground">Kept as history; the month can be added again on the lease page.</span>
            </div>
          </div>
        )}
      </div>
      <div className="flex items-center gap-2">
        <PinControl item={item} />
        {item.lift_hold && (
          <Button size="sm" variant="outline" className="h-8 text-xs" disabled={busy || cancelling} onClick={lift}>
            {busy && !cancelling ? <Loader2 className="h-3 w-3 animate-spin" /> : "Lift hold"}
          </Button>
        )}
        {item.cancel && !cancelling && (
          <Button size="sm" variant="outline" className="h-8 text-xs text-red-700" disabled={busy} onClick={() => setCancelling(true)}>
            Cancel
          </Button>
        )}
        <Link href={item.link} className="text-xs font-semibold text-primary hover:underline">Open →</Link>
      </div>
    </div>
  );
}
