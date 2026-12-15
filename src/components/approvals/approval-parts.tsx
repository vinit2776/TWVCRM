"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Loader2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiErrorMessage, formatCurrency } from "@/lib/utils";
import { emitApprovalChanged } from "@/lib/approval-events";
import { computeBatchDate, formatBatchDate, type PaymentBatchType } from "@/lib/payment-batch";
import { PAYMENT_BATCH_TYPES, PAYMENT_BATCH_TYPE_LABELS } from "@/lib/constants";
import {
  PRIORITY_LABELS,
  canDecideFromList,
  type ApprovalPriority,
  type DecisionRequest,
  type WaitingItem,
} from "@/lib/waiting-for-me-types";

export async function sendDecision(req: DecisionRequest, extra?: Record<string, unknown>): Promise<string | null> {
  try {
    const res = await fetch(req.url, {
      method: req.method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...(req.body ?? {}), ...(extra ?? {}) }),
    });
    if (res.ok) return null;
    const json = await res.json().catch(() => null);
    return apiErrorMessage(json?.error, "Could not complete that");
  } catch {
    return "Network error";
  }
}

export const PRIORITY_PILL: Record<ApprovalPriority, string> = {
  urgent: "bg-red-50 text-red-700 border-red-200",
  week: "bg-amber-50 text-amber-800 border-amber-200",
  routine: "bg-slate-100 text-slate-600 border-slate-200",
  old: "bg-slate-50 text-slate-400 border-slate-200",
};

export function PriorityPill({ p }: { p: ApprovalPriority }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${PRIORITY_PILL[p]}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {PRIORITY_LABELS[p]}
    </span>
  );
}

export function KindPill({ label }: { label: string }) {
  return <span className="inline-flex rounded-full bg-purple-100 px-2 py-0.5 text-[11px] font-semibold text-purple-800">{label}</span>;
}

/** The main line: why it was asked, or the plain title when the requester gave no reason. */
export function headline(item: WaitingItem): string {
  return item.purpose?.trim() || item.title;
}

/** The reference shown under the headline, e.g. "PR-2610-037 · maintenance". */
export function reference(item: WaitingItem): string {
  return item.purpose?.trim() ? `${item.title.replace(/ — approval needed$/, "")}` : item.subtitle;
}

export function askedOn(iso: string): { date: string; ago: string } {
  const d = new Date(iso);
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
  const hours = Math.floor((Date.now() - d.getTime()) / 3_600_000);
  return {
    date: d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }),
    ago: days >= 1 ? `${days} day${days === 1 ? "" : "s"} ago` : hours >= 1 ? `${hours} h ago` : "just now",
  };
}

export function dueLabel(due: string | null | undefined): { text: string; late: boolean } | null {
  if (!due) return null;
  const today = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) + "T00:00:00+05:30");
  const d = new Date(`${due}T00:00:00+05:30`);
  const diff = Math.round((d.getTime() - today.getTime()) / 86_400_000);
  if (diff < 0) return { text: `${-diff} day${diff === -1 ? "" : "s"} past due`, late: true };
  if (diff === 0) return { text: "Due today", late: true };
  return { text: `Due in ${diff} day${diff === 1 ? "" : "s"}`, late: false };
}

/** Who asked, when, and the kind's own facts, as a small labelled grid. */
export function Facts({ item, columns = 4 }: { item: WaitingItem; columns?: 2 | 4 }) {
  const asked = askedOn(item.created_at);
  const facts = [
    { label: "Asked by", value: item.requested_by || "Not recorded" },
    { label: "Asked on", value: `${asked.date} · ${asked.ago}` },
    ...(item.facts ?? []),
  ];
  return (
    <dl className={`grid gap-x-4 gap-y-2 rounded-lg bg-slate-50 px-3 py-2.5 ${columns === 4 ? "grid-cols-2 xl:grid-cols-3" : "grid-cols-2"}`}>
      {facts.map((f) => (
        <div key={f.label} className="min-w-0">
          <dt className="text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground">{f.label}</dt>
          <dd className="break-words text-[13px] font-medium leading-snug">{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Lines({ item }: { item: WaitingItem }) {
  const lines = item.lines ?? [];
  if (lines.length === 0) return null;
  const more = (item.line_count ?? lines.length) - lines.length;
  return (
    <ul className="text-[13px]">
      {lines.map((l, i) => (
        <li key={i} className="flex justify-between gap-3 border-b border-dashed py-1 last:border-0">
          <span className="min-w-0 truncate">
            {l.name}
            {l.qty ? <span className="text-muted-foreground"> × {l.qty}</span> : null}
          </span>
          {l.amount != null ? <span className="shrink-0 tabular-nums">{formatCurrency(l.amount)}</span> : null}
        </li>
      ))}
      {more > 0 && <li className="pt-1 text-xs text-muted-foreground">and {more} more</li>}
    </ul>
  );
}

export function Warning({ item }: { item: WaitingItem }) {
  if (!item.warning) return null;
  return (
    <p className="flex items-start gap-1.5 rounded-md bg-amber-50 px-2.5 py-1.5 text-[12.5px] text-amber-900">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      {item.warning}
    </p>
  );
}

export function NoReasonNote({ item }: { item: WaitingItem }) {
  if (canDecideFromList(item) || !item.decision) return null;
  return (
    <p className="rounded-md bg-slate-100 px-2.5 py-1.5 text-[12.5px] text-slate-700">
      No reason or items were given, so open it to decide.
    </p>
  );
}

/**
 * Approve / reject for one item. Approve asks once more before sending
 * (most of these move money or customers); vendor bills ask for the pay batch
 * instead. Items without enough on screen get a Review link only.
 */
export function DecisionBar({
  item,
  compact = false,
  onDone,
}: {
  item: WaitingItem;
  compact?: boolean;
  onDone?: () => void;
}) {
  const d = item.decision;
  const [mode, setMode] = useState<"idle" | "confirm" | "batch" | "reject">("idle");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const decidable = canDecideFromList(item);

  async function approve(batch?: PaymentBatchType) {
    if (!d) return;
    setBusy(true);
    const err = await sendDecision(d.approve, batch ? { batch_type: batch } : undefined);
    setBusy(false);
    if (err) return void toast.error(err);
    toast.success(`${item.label} approved`);
    setMode("idle");
    emitApprovalChanged();
    onDone?.();
  }

  async function reject() {
    if (!d?.reject) return;
    const r = d.reject;
    const text = reason.trim();
    if (r.reasonKeys.length > 0 && text.length < r.minLength) {
      return void toast.error(`Please give a reason of at least ${r.minLength} characters`);
    }
    const extra: Record<string, unknown> = {};
    if (text) r.reasonKeys.forEach((k) => { extra[k] = text; });
    setBusy(true);
    const err = await sendDecision(r.request, extra);
    setBusy(false);
    if (err) return void toast.error(err);
    toast.success(`${item.label}: ${r.label.toLowerCase()} done`);
    setMode("idle");
    setReason("");
    emitApprovalChanged();
    onDone?.();
  }

  const open = (
    <Link href={item.link} className="text-xs font-semibold text-primary hover:underline">
      Open →
    </Link>
  );

  if (!d || !decidable) {
    return (
      <div className="flex items-center gap-2">
        <Button asChild size="sm" variant="outline" className={compact ? "h-9 flex-1" : "h-8"}>
          <Link href={item.link}>Review →</Link>
        </Button>
      </div>
    );
  }

  const askReason = (d.reject?.reasonKeys.length ?? 0) > 0;
  const btn = compact ? "h-9 flex-1 text-[13px]" : "h-8 text-xs";

  if (mode === "batch") {
    return (
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground">When should accounts pay this bill?</p>
        <div className="grid grid-cols-3 gap-1.5">
          {PAYMENT_BATCH_TYPES.map((bt) => (
            <button
              key={bt}
              type="button"
              disabled={busy}
              onClick={() => approve(bt)}
              className="rounded-md border border-emerald-200 bg-emerald-50/60 px-2 py-1.5 text-left transition-colors hover:bg-emerald-100 disabled:opacity-50"
            >
              <p className="text-xs font-semibold">{PAYMENT_BATCH_TYPE_LABELS[bt]}</p>
              <p className="text-[10px] text-muted-foreground">{formatBatchDate(computeBatchDate(bt))}</p>
            </button>
          ))}
        </div>
        <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={busy} onClick={() => setMode("idle")}>
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : "Cancel"}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {mode === "reject" && askReason && (
        <Input
          autoFocus
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={d.reject!.minLength > 0 ? "Reason (required)" : "Reason (optional)"}
          className="h-9 text-sm"
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        {mode === "reject" ? (
          <>
            <Button size="sm" variant="destructive" className={btn} disabled={busy} onClick={reject}>
              {busy ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <XCircle className="mr-1 h-3.5 w-3.5" />}
              Confirm {d.reject!.label.toLowerCase()}
            </Button>
            <Button size="sm" variant="ghost" className={btn} disabled={busy} onClick={() => { setMode("idle"); setReason(""); }}>Cancel</Button>
          </>
        ) : mode === "confirm" ? (
          <>
            <Button size="sm" className={`${btn} bg-green-600 hover:bg-green-700`} disabled={busy} onClick={() => approve()}>
              {busy ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <CheckCircle2 className="mr-1 h-3.5 w-3.5" />}
              Confirm approve{item.amount ? ` ${formatCurrency(item.amount)}` : ""}
            </Button>
            <Button size="sm" variant="ghost" className={btn} disabled={busy} onClick={() => setMode("idle")}>Cancel</Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              className={`${btn} bg-green-600 hover:bg-green-700`}
              onClick={() => setMode(d.pick === "payment_batch" ? "batch" : "confirm")}
            >
              <CheckCircle2 className="mr-1 h-3.5 w-3.5" />Approve
            </Button>
            {d.reject && (
              <Button size="sm" variant="outline" className={`${btn} text-destructive hover:text-destructive`} onClick={() => setMode("reject")}>
                <XCircle className="mr-1 h-3.5 w-3.5" />{d.reject.label}
              </Button>
            )}
            {!compact && <span className="ml-auto">{open}</span>}
          </>
        )}
      </div>
    </div>
  );
}
