"use client";

import { createContext, useContext, useState } from "react";
import { Hourglass, Loader2, Pin as PinIcon, PinOff } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { emitApprovalChanged } from "@/lib/approval-events";
import { EXPIRY_OFF_HINT, dayCountOf, expiryOf, itemIdOf } from "@/lib/approval-expiry";
import type { WaitingItem } from "@/lib/waiting-for-me-types";
import { sendDecision } from "./approval-parts";

/**
 * The 14-day countdown and pins, shared by the cards, the inbox, On hold and
 * My requests. A context carries whether expiry is on and whether this viewer
 * may pin anything, so the deeply nested rows don't need extra props.
 */
interface ExpiryContextValue {
  /** app_settings.approval_expiry_enabled. While false nothing will lapse yet. */
  enabled: boolean;
  /** The viewer may pin or unpin the items shown (admin/manager, or their own requests). */
  canPin: boolean;
}

const ExpiryContext = createContext<ExpiryContextValue>({ enabled: false, canPin: false });

export function ExpiryProvider({ enabled, canPin, children }: ExpiryContextValue & { children: React.ReactNode }) {
  return <ExpiryContext.Provider value={{ enabled, canPin }}>{children}</ExpiryContext.Provider>;
}

const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });

const TONE: Record<"quiet" | "soon" | "last", string> = {
  quiet: "bg-slate-50 text-slate-500 border-slate-200",
  soon: "bg-amber-50 text-amber-800 border-amber-200",
  last: "bg-red-50 text-red-700 border-red-200",
};

/**
 * While expiry is on: "12 days left", amber at 3 or fewer, red at 1 and "Due to lapse today" after.
 * While it is off: a grey "Day 46 of 14", since nothing will lapse yet.
 * A pinned item shows who pinned it instead.
 */
export function ExpiryPill({ item }: { item: WaitingItem }) {
  const { enabled } = useContext(ExpiryContext);
  if (item.pinned) return <PinBadge item={item} />;
  const e = expiryOf(item);
  if (!e) return null;
  if (!enabled) {
    const day = dayCountOf(item);
    if (!day) return null;
    return (
      <span title={EXPIRY_OFF_HINT} className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${TONE.quiet}`}>
        <Hourglass className="h-3 w-3" />
        {day}
        <span className="sr-only"> ({EXPIRY_OFF_HINT})</span>
      </span>
    );
  }
  const title = enabled ? `Lapses ${shortDate(item.expires_at!)} unless it is decided or pinned` : EXPIRY_OFF_HINT;
  return (
    <span title={title} className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${TONE[e.tone]}`}>
      <Hourglass className="h-3 w-3" />
      {e.text}
      {!enabled && <span className="sr-only"> ({EXPIRY_OFF_HINT})</span>}
    </span>
  );
}

export function PinBadge({ item }: { item: WaitingItem }) {
  if (!item.pinned) return null;
  const p = item.pinned;
  return (
    <span
      title={`Pinned on ${shortDate(p.at)}, so it won't lapse${p.note ? `: ${p.note}` : ""}`}
      className="inline-flex shrink-0 items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-800"
    >
      <PinIcon className="h-3 w-3" />
      Pinned by {p.by_name}
    </span>
  );
}

/** Pin (with an optional note) or Unpin. Hidden for kinds that never lapse and for viewers who may not pin. */
export function PinControl({ item, compact = false }: { item: WaitingItem; compact?: boolean }) {
  const { canPin } = useContext(ExpiryContext);
  const [mode, setMode] = useState<"idle" | "note">("idle");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  if (!canPin || item.never_expires) return null;

  async function send(method: "POST" | "DELETE") {
    setBusy(true);
    const err = await sendDecision({
      method,
      url: "/api/approvals/pins",
      body: { kind: item.kind, item_id: itemIdOf(item), ...(method === "POST" && note.trim() ? { note: note.trim() } : {}) },
    });
    setBusy(false);
    if (err) return void toast.error(err);
    toast.success(method === "POST" ? "Pinned: it won't lapse" : "Unpinned: the 14-day clock applies again");
    setMode("idle");
    setNote("");
    emitApprovalChanged();
  }

  const size = compact ? "h-9 text-[13px]" : "h-8 text-xs";
  if (item.pinned) {
    return (
      <Button size="sm" variant="ghost" className={`${size} text-muted-foreground`} disabled={busy} onClick={() => send("DELETE")}>
        {busy ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <PinOff className="mr-1 h-3.5 w-3.5" />}Unpin
      </Button>
    );
  }
  if (mode === "note") {
    return (
      <div className="flex w-full flex-wrap items-center gap-2">
        <Input
          autoFocus
          value={note}
          maxLength={300}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Why keep it open? (optional)"
          className="h-8 min-w-[12rem] flex-1 text-xs"
          aria-label="Pin note"
        />
        <Button size="sm" variant="outline" className={size} disabled={busy} onClick={() => send("POST")}>
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : "Pin"}
        </Button>
        <Button size="sm" variant="ghost" className={size} disabled={busy} onClick={() => { setMode("idle"); setNote(""); }}>Cancel</Button>
      </div>
    );
  }
  return (
    <Button size="sm" variant="ghost" className={`${size} text-muted-foreground`} title="Keep this from lapsing after 14 days" onClick={() => setMode("note")}>
      <PinIcon className="mr-1 h-3.5 w-3.5" />Pin
    </Button>
  );
}
