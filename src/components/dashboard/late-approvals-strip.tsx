"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCurrentUser } from "@/providers/current-user-provider";
import { useWaitingForMe } from "@/hooks/use-waiting-for-me";
import { isLate } from "@/lib/waiting-for-me-types";

const SNOOZE_MS = 4 * 60 * 60 * 1000;
const KEY = "late-approvals-snooze";

/**
 * A strip under the top bar while anything has waited more than a day. It can
 * be snoozed for four hours but not switched off, and it comes back early if
 * more approvals go late than were late when it was snoozed.
 */
export function LateApprovalsStrip() {
  const { user } = useCurrentUser();
  const isApprover = user?.role === "admin" || user?.role === "manager";
  const { items, lateCount } = useWaitingForMe(isApprover);
  const [snooze, setSnooze] = useState<{ until: number; count: number } | null>(null);
  // Held in state so the render stays pure; ticks each minute so a snooze lapses on its own.
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(KEY);
      if (raw) setSnooze(JSON.parse(raw));
    } catch {
      // A broken snooze value just means the strip shows.
    }
  }, []);

  if (!isApprover || lateCount === 0) return null;
  if (snooze && snooze.until > now && lateCount <= snooze.count) return null;

  const oldest = items.find((i) => isLate(i));
  const days = oldest ? Math.floor((now - new Date(oldest.created_at).getTime()) / 86400000) : 0;

  function snoozeNow() {
    const next = { until: Date.now() + SNOOZE_MS, count: lateCount };
    setSnooze(next);
    try {
      window.localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Storage blocked: the snooze lasts until the page reloads.
    }
  }

  return (
    <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-900 lg:px-6">
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1">
        <b>{lateCount} {lateCount === 1 ? "approval has" : "approvals have"} waited more than a day.</b>
        {oldest && <span className="text-red-800"> Oldest: {oldest.title} ({days}d).</span>}
      </span>
      <Button asChild size="sm" className="h-7 bg-red-700 text-xs hover:bg-red-800">
        <Link href="/approvals">Review now</Link>
      </Button>
      <Button size="sm" variant="ghost" className="h-7 text-xs text-red-800 hover:bg-red-100" onClick={snoozeNow}>
        Snooze 4h
      </Button>
    </div>
  );
}
