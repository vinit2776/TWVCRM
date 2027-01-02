"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Inbox, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatCurrency } from "@/lib/utils";
import { onApprovalChanged } from "@/lib/approval-events";
import { APPROVAL_EXPIRY_DAYS } from "@/lib/approval-expiry";
import { findLinked } from "@/lib/approval-link";
import type { WaitingItem } from "@/lib/waiting-for-me-types";
import { KindPill, askedOn } from "./approval-parts";
import { ExpiryPill, ExpiryProvider, PinControl } from "./expiry-parts";
import { CopyLinkButton } from "./copy-link-button";

export interface MineResponse {
  items: WaitingItem[];
  lapsed: WaitingItem[];
  failed_kinds: string[];
  expiry_enabled: boolean;
}

/** The signed-in person's own requests; the page reads it too, for the tab badge and shared links. */
export function useMyRequests() {
  const [data, setData] = useState<MineResponse | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/approvals/mine", { cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.data) throw new Error("load failed");
      setData(json.data as MineResponse);
      setError(false);
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    void load();
    return onApprovalChanged(() => void load());
  }, [load]);

  return { data, error, reload: load };
}

/**
 * What the signed-in person asked for: lapsed ones to send again, then those
 * still waiting for someone else to decide.
 */
export function MyRequests({ data, error, linked }: { data: MineResponse | null; error: boolean; linked: string | null }) {
  const found = data ? (findLinked(data.items, linked) ?? findLinked(data.lapsed, linked)) : null;
  useEffect(() => {
    if (found) document.getElementById(`mine-${found.id}`)?.scrollIntoView({ block: "center" });
  }, [found]);

  if (!data) {
    return error ? (
      <p className="py-8 text-center text-sm text-muted-foreground">Your requests could not be loaded. Try refreshing.</p>
    ) : (
      <div className="flex items-center justify-center py-12 text-muted-foreground">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" />
        <span className="text-sm">Loading…</span>
      </div>
    );
  }

  return (
    <ExpiryProvider enabled={data.expiry_enabled} canPin>
      <div className="space-y-3">
        {data.failed_kinds.length > 0 && (
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Some kinds of request could not be loaded just now, so this list may be short.
          </p>
        )}
        {data.lapsed.length > 0 && (
          <div className="overflow-hidden rounded-xl border border-red-200 bg-red-50/60">
            <p className="border-b border-red-200 px-4 py-2 text-xs font-semibold text-red-800">
              Expired: nobody decided within {APPROVAL_EXPIRY_DAYS} days. Send again anything you still need.
            </p>
            <div className="divide-y divide-red-100">
              {data.lapsed.map((i) => <LapsedRow key={i.id} item={i} highlight={found?.id === i.id} />)}
            </div>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Requests you sent that are still waiting for a decision. {data.expiry_enabled
            ? `Anything not decided within ${APPROVAL_EXPIRY_DAYS} days lapses unless it is pinned.`
            : `Once expiry is switched on, anything not decided within ${APPROVAL_EXPIRY_DAYS} days will lapse unless it is pinned.`}
        </p>
        {data.items.length === 0 ? (
          <Card>
            <CardContent className="py-12 text-center">
              <Inbox className="mx-auto mb-3 h-10 w-10 text-slate-300" />
              <p className="text-sm font-medium">Nothing waiting</p>
              <p className="mt-1 text-xs text-muted-foreground">None of your requests are waiting for a decision.</p>
            </CardContent>
          </Card>
        ) : (
          <div className="divide-y rounded-xl border bg-card">
            {data.items.map((i) => <MyRequestRow key={i.id} item={i} highlight={found?.id === i.id} />)}
          </div>
        )}
      </div>
    </ExpiryProvider>
  );
}

const HIGHLIGHT = "bg-teal-50 shadow-[inset_3px_0_0_hsl(var(--primary))]";

function LapsedRow({ item, highlight }: { item: WaitingItem; highlight: boolean }) {
  return (
    <div id={`mine-${item.id}`} className={`flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 ${highlight ? HIGHLIGHT : ""}`}>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <KindPill label={item.label} />
          <span className="rounded-full bg-red-700 px-2 py-0.5 text-[11px] font-semibold text-white">Expired</span>
        </div>
        <p className="truncate text-sm font-semibold">{item.purpose?.trim() || item.title}</p>
        <p className="truncate text-xs text-muted-foreground">
          {item.purpose?.trim() ? `${item.title} · ` : ""}
          {item.lapsed_at ? `expired ${askedOn(item.lapsed_at).date}` : "expired"}
        </p>
      </div>
      {item.amount != null && <span className="text-sm font-semibold tabular-nums">{formatCurrency(item.amount)}</span>}
      <Button asChild size="sm" variant="outline" className="h-8 text-xs">
        <Link href={item.link}>Open to send again →</Link>
      </Button>
    </div>
  );
}

function MyRequestRow({ item, highlight }: { item: WaitingItem; highlight: boolean }) {
  const facts = Object.fromEntries((item.facts ?? []).map((f) => [f.label, f.value]));
  return (
    <div id={`mine-${item.id}`} className={`flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3 ${highlight ? HIGHLIGHT : ""}`}>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <KindPill label={item.label} />
          <ExpiryPill item={item} />
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <Link href={item.link} className="truncate text-sm font-semibold hover:underline">{item.purpose?.trim() || item.title}</Link>
          {item.amount != null && <span className="shrink-0 text-sm font-semibold tabular-nums">{formatCurrency(item.amount)}</span>}
        </div>
        <p className="truncate text-xs text-muted-foreground">
          {item.purpose?.trim() ? `${item.title} · ` : ""}
          {facts["Status"] ?? "Waiting for approval"} · waiting on {(facts["Waiting on"] ?? "an approver").toLowerCase()} · sent {askedOn(item.clock_at ?? item.created_at).date}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <PinControl item={item} />
        <CopyLinkButton item={item} />
        <Link href={item.link} className="text-xs font-semibold text-primary hover:underline">Open →</Link>
      </div>
    </div>
  );
}
