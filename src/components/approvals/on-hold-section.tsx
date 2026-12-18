"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Loader2, PauseCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/utils";
import { emitApprovalChanged } from "@/lib/approval-events";
import type { WaitingItem } from "@/lib/waiting-for-me-types";
import { dueLabel, sendDecision } from "./approval-parts";

/**
 * Paused items, kept for reference below the approvals list. They are not
 * waiting for anyone, so they are grey, folded by default and never counted.
 * The only action is Lift hold, which sends the item back to the list.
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
        <span className="text-xs text-muted-foreground">Paused, not waiting for approval and not counted above. Lift hold to bring one back.</span>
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

  return (
    <div className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3 text-slate-600">
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <Link href={item.link} className="truncate text-sm font-semibold text-slate-700 hover:underline">{item.title}</Link>
          {item.amount != null && <span className="shrink-0 text-sm font-semibold tabular-nums">{formatCurrency(item.amount)}</span>}
        </div>
        <p className="text-xs">
          {facts}
          {due ? ` · ${due.text}` : ""}
        </p>
        <p className="mt-1 text-xs">
          <span className="font-semibold text-slate-700">Held because:</span> {item.purpose || "no reason recorded"}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {item.lift_hold && (
          <Button size="sm" variant="outline" className="h-8 text-xs" disabled={busy} onClick={lift}>
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : "Lift hold"}
          </Button>
        )}
        <Link href={item.link} className="text-xs font-semibold text-primary hover:underline">Open →</Link>
      </div>
    </div>
  );
}
