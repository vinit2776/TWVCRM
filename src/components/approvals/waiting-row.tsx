"use client";

import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiErrorMessage } from "@/lib/utils";
import { emitApprovalChanged } from "@/lib/approval-events";
import { isLate, type DecisionRequest, type WaitingItem } from "@/lib/waiting-for-me-types";

function timeAgo(iso: string): string {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

async function send(req: DecisionRequest, extra?: Record<string, unknown>): Promise<string | null> {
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

/**
 * One waiting approval. Kinds that can be decided with a click get Approve and
 * Reject here (approve asks to be confirmed once, since most move money or
 * customers). The rest open their own page. Whether the person is *allowed* is
 * still decided by the route, so a refusal shows its reason and changes nothing.
 */
export function WaitingRow({ item, onDecideHere }: { item: WaitingItem; onDecideHere: () => void }) {
  const d = item.decision;
  const [mode, setMode] = useState<"idle" | "confirm" | "reject">("idle");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  const late = isLate(item);
  const body = (
    <>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <Badge variant="secondary" className="text-[10px] px-1.5 py-0 bg-purple-100 text-purple-800 shrink-0">{item.label}</Badge>
          <p className="text-sm font-medium truncate">{item.title}</p>
        </div>
        <p className="text-xs text-muted-foreground truncate mt-0.5">{item.subtitle}</p>
      </div>
      <span className={`text-xs shrink-0 ml-3 ${late ? "font-semibold text-red-700" : "text-muted-foreground"}`}>{timeAgo(item.created_at)}</span>
    </>
  );
  const box = "flex w-full items-center rounded-md px-3 py-2.5 text-left hover:bg-muted/40 transition-colors";

  const open =
    item.inline && item.link === "/approvals" ? (
      <button type="button" className={box} onClick={onDecideHere}>{body}</button>
    ) : (
      <Link href={item.link} className={box}>{body}</Link>
    );

  async function approve() {
    if (!d) return;
    setBusy(true);
    const err = await send(d.approve);
    setBusy(false);
    if (err) return void toast.error(err);
    toast.success(`${item.label} approved`);
    emitApprovalChanged();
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
    const err = await send(r.request, extra);
    setBusy(false);
    if (err) return void toast.error(err);
    toast.success(`${item.label}: ${r.label.toLowerCase()} done`);
    emitApprovalChanged();
  }

  const askReason = (d?.reject?.reasonKeys.length ?? 0) > 0;

  return (
    <div className="rounded-md border bg-card">
      {open}
      {d && (
        <div className="border-t px-3 py-2 space-y-2">
          {mode === "reject" && askReason && (
            <Input
              autoFocus
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={d.reject!.minLength > 0 ? "Reason (required)" : "Reason (optional)"}
              className="h-8 text-xs"
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {mode === "reject" ? (
              <>
                <Button size="sm" variant="destructive" className="h-7 text-xs" disabled={busy} onClick={reject}>
                  {busy ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <XCircle className="h-3 w-3 mr-1" />}
                  Confirm {d.reject!.label.toLowerCase()}
                </Button>
                <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={busy} onClick={() => { setMode("idle"); setReason(""); }}>Cancel</Button>
              </>
            ) : mode === "confirm" ? (
              <>
                <Button size="sm" className="h-7 text-xs bg-green-600 hover:bg-green-700" disabled={busy} onClick={approve}>
                  {busy ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : <CheckCircle2 className="h-3 w-3 mr-1" />}
                  Confirm approve
                </Button>
                <Button size="sm" variant="ghost" className="h-7 text-xs" disabled={busy} onClick={() => setMode("idle")}>Cancel</Button>
              </>
            ) : (
              <>
                <Button size="sm" className="h-7 text-xs bg-green-600 hover:bg-green-700" onClick={() => setMode("confirm")}>
                  <CheckCircle2 className="h-3 w-3 mr-1" />Approve
                </Button>
                {d.reject && (
                  <Button size="sm" variant="outline" className="h-7 text-xs text-destructive hover:text-destructive" onClick={() => setMode("reject")}>
                    <XCircle className="h-3 w-3 mr-1" />{d.reject.label}
                  </Button>
                )}
                <Link href={item.link} className="ml-auto text-xs font-medium text-primary hover:underline">Open →</Link>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
