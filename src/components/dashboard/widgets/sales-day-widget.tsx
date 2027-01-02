"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { JUNK_REASON_LABELS, LEAD_SOURCE_LABELS, type JunkReason } from "@/lib/constants";
import { dayLabel, istDayKey } from "@/lib/lead-days";
import type { PersonWork, SalesDayBucket, SalesDayRow } from "@/lib/sales-day";
import { cn } from "@/lib/utils";

interface SalesDay {
  date: string;
  today: string;
  counts: { total: number; acted: number; notActed: number; junk: number };
  rows: SalesDayRow[];
  waiting: SalesDayRow[];
  waitingDays: number;
  work: {
    people: (PersonWork & { name: string })[];
    followUpsDue: number;
    followUpsDone: number;
    toursHeld: number;
  };
}

type Filter = "all" | SalesDayBucket;

const BUCKET_LABELS: Record<SalesDayBucket, string> = { acted: "Acted", not_acted: "Not acted", junk: "Junk" };
const BUCKET_STYLES: Record<SalesDayBucket, string> = {
  acted: "bg-green-100 text-green-800",
  not_acted: "bg-red-100 text-red-800",
  junk: "bg-zinc-100 text-zinc-600",
};

const timeIst = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });

const shiftDay = (key: string, by: number) => {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + by);
  return d.toISOString().slice(0, 10);
};

function whatWasDone(r: SalesDayRow): string {
  if (r.bucket === "junk") {
    return r.junkReason ? `Junk: ${JUNK_REASON_LABELS[r.junkReason as JunkReason] ?? r.junkReason}` : "Marked junk or spam";
  }
  if (!r.done) return "Nothing yet";
  const sameDay = istDayKey(r.done.at) === istDayKey(r.cameInAt);
  return `${r.done.label} · ${sameDay ? timeIst(r.done.at) : dayLabel(istDayKey(r.done.at))}`;
}

function LeadLines({ rows, showDay }: { rows: SalesDayRow[]; showDay?: boolean }) {
  return (
    <ul className="divide-y">
      {rows.map((r) => (
        <li key={`${r.leadId}-${r.cameInAt}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
          <Link href={`/leads/${r.leadId}`} className="min-w-0 flex-1 basis-40 truncate font-medium hover:underline">
            {r.name}
            {r.repeat && <span className="ml-2 text-xs font-normal text-muted-foreground">repeat</span>}
          </Link>
          <span className="text-xs text-muted-foreground">{LEAD_SOURCE_LABELS[r.source] ?? r.source}</span>
          {showDay ? (
            <span className="text-xs text-muted-foreground">came in {dayLabel(istDayKey(r.cameInAt))}</span>
          ) : (
            <>
              <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", BUCKET_STYLES[r.bucket])}>{BUCKET_LABELS[r.bucket]}</span>
              <span className="basis-full text-xs text-muted-foreground sm:basis-56">{whatWasDone(r)}</span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

export function SalesDayWidget() {
  const [date, setDate] = useState(() => istDayKey(new Date()));
  const [filter, setFilter] = useState<Filter>("all");
  const [showWaiting, setShowWaiting] = useState(false);
  // The answer is kept with what was asked, so a slow reply for another day is never shown.
  const [result, setResult] = useState<{ date: string; data: SalesDay | null } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/dashboard/sales-day?date=${date}`, { signal: controller.signal })
      .then(async (res) => (res.ok ? ((await res.json()).data as SalesDay) : null))
      .then((data) => setResult({ date, data }))
      .catch(() => {
        if (!controller.signal.aborted) setResult({ date, data: null });
      });
    return () => controller.abort();
  }, [date]);

  const loading = result?.date !== date;
  const data = loading ? null : result.data;
  const today = istDayKey(new Date());
  const rows = data?.rows.filter((r) => filter === "all" || r.bucket === filter) ?? [];

  const tiles: { id: Filter; label: string; value: number; tone: string }[] = data
    ? [
        { id: "all", label: "Leads came in", value: data.counts.total, tone: "" },
        { id: "acted", label: "Acted upon", value: data.counts.acted, tone: "text-green-700" },
        { id: "not_acted", label: "Not acted upon", value: data.counts.notActed, tone: "text-red-700" },
        { id: "junk", label: "Junk / spam", value: data.counts.junk, tone: "text-muted-foreground" },
      ]
    : [];

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 pb-3 sm:flex-row sm:items-center sm:justify-between">
        <CardTitle className="text-base">
          Leads by day · {dayLabel(date)}
          <span className="ml-2 text-xs font-normal text-muted-foreground">All locations</span>
        </CardTitle>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" aria-label="Previous day" onClick={() => setDate(shiftDay(date, -1))}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Input type="date" aria-label="Day" className="w-40" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} />
          <Button variant="outline" size="icon" aria-label="Next day" disabled={date >= today} onClick={() => setDate(shiftDay(date, 1))}>
            <ChevronRight className="h-4 w-4" />
          </Button>
          <Button variant="outline" size="sm" disabled={date === today} onClick={() => setDate(today)}>
            Today
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 pt-0">
        {loading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : !data ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Could not load this day. Pick it again or reload the page.</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {tiles.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={filter === t.id}
                  onClick={() => setFilter(t.id)}
                  className={cn("rounded-lg border px-3 py-2 text-left hover:bg-muted/50", filter === t.id && "border-primary ring-1 ring-primary")}
                >
                  <span className={cn("block text-2xl font-bold", t.tone)}>{t.value}</span>
                  <span className="text-xs text-muted-foreground">{t.label}</span>
                </button>
              ))}
            </div>

            {rows.length ? (
              <div className="max-h-96 overflow-y-auto">
                <LeadLines rows={rows} />
              </div>
            ) : (
              <p className="py-2 text-sm text-muted-foreground">No leads here for this day.</p>
            )}

            {data.waiting.length > 0 && (
              <div className="rounded-md border-l-4 border-red-500 bg-red-50 px-3 py-2 dark:bg-red-950/20">
                <button type="button" className="text-left text-sm font-medium" aria-expanded={showWaiting} onClick={() => setShowWaiting((v) => !v)}>
                  {data.waiting.length} still waiting from the {data.waitingDays} days before · {showWaiting ? "Hide" : "View"}
                </button>
                {showWaiting && (
                  <div className="max-h-72 overflow-y-auto">
                    <LeadLines rows={data.waiting} showDay />
                  </div>
                )}
              </div>
            )}

            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">What sales did on this day</h3>
              <p className="text-sm">
                Follow-ups due that day: <b>{data.work.followUpsDone} of {data.work.followUpsDue}</b> done · Tours held: <b>{data.work.toursHeld}</b>
              </p>
              {data.work.people.length === 0 ? (
                <p className="mt-1 text-sm text-muted-foreground">Nothing logged.</p>
              ) : (
                <ul className="mt-1 divide-y">
                  {data.work.people.map((p) => (
                    <li key={p.userId} className="py-1.5 text-sm">
                      <span className="font-medium">{p.name}</span>
                      <span className="text-muted-foreground">
                        {" "}· {p.calls} calls · {p.leadsWorked} leads worked · {p.followUpsSet} follow-ups set · {p.proposals} {p.proposals === 1 ? "proposal" : "proposals"}
                        {p.callsNoOutcome > 0 && ` · ${p.callsNoOutcome} calls with no outcome`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
