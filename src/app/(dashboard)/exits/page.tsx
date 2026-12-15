"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { EXIT_STEP_OVERDUE_DAYS, EXIT_STEP_TITLES, type ExitStepKey } from "@/lib/exit-guide";
import type { ExitTask } from "@/lib/exit-tasks-server";
import { formatCurrency, formatDate } from "@/lib/utils";

const STEP_NUMBER: Record<ExitStepKey, number> = { complete: 1, sales: 2, inspect: 3, verify: 4, accounts: 5, refund: 6 };
type Filter = "mine" | "all" | "overdue";

/** Every exit in progress: which step it's on, who it waits on, and for how long. */
export default function ExitsPage() {
  const [data, setData] = useState<{ items: ExitTask[]; mine: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("mine");

  useEffect(() => {
    fetch("/api/exits", { cache: "no-store" })
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!res.ok) throw new Error(json?.error || "Couldn't load the exits");
        setData(json.data);
        if ((json.data?.mine ?? []).length === 0) setFilter("all");
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  const rows = useMemo(() => {
    const items = data?.items ?? [];
    if (filter === "mine") return items.filter((t) => data?.mine.includes(t.exitId));
    if (filter === "overdue") return items.filter((t) => t.steps.some((s) => s.overdue));
    return items;
  }, [data, filter]);

  const all = data?.items ?? [];
  const held = all.reduce((n, t) => n + t.depositHeld, 0);
  const overdue = all.filter((t) => t.steps.some((s) => s.overdue)).length;

  return (
    <div className="space-y-4">
      <PageBreadcrumb current={{ label: "Exits & refunds" }} />
      <div>
        <h1 className="text-2xl font-bold">Exits &amp; refunds</h1>
        <p className="text-sm text-muted-foreground">
          Every exit until its deposit is refunded. Each one goes through six steps; this shows which step it&apos;s on and who it&apos;s waiting for.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={filter === "mine" ? "default" : "outline"} onClick={() => setFilter("mine")}>Waiting on me ({data?.mine.length ?? 0})</Button>
        <Button size="sm" variant={filter === "all" ? "default" : "outline"} onClick={() => setFilter("all")}>All open ({all.length})</Button>
        <Button size="sm" variant={filter === "overdue" ? "default" : "outline"} onClick={() => setFilter("overdue")}>Overdue, {EXIT_STEP_OVERDUE_DAYS}+ days ({overdue})</Button>
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base">
            Open exits
            {all.length > 0 && <Badge variant="secondary" className="bg-amber-100 text-amber-800">{all.length} open · {formatCurrency(held)} deposit held</Badge>}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {error ? (
            <p className="text-sm text-destructive">{error}</p>
          ) : !data ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{filter === "mine" ? "Nothing waiting on you." : filter === "overdue" ? "Nothing overdue." : "No exits in progress."}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
                    <th className="px-3 py-2 font-medium">Contract</th>
                    <th className="px-3 py-2 font-medium">Last day</th>
                    <th className="px-3 py-2 text-right font-medium">Deposit held</th>
                    <th className="px-3 py-2 font-medium">Step now</th>
                    <th className="px-3 py-2 font-medium">Waiting on</th>
                    <th className="px-3 py-2 text-right font-medium">Days</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((t) => (
                    <tr key={t.exitId} className="border-b align-top last:border-0">
                      <td className="px-3 py-2">
                        <div className="font-mono font-medium">{t.contractNumber}</div>
                        <div className="text-xs text-muted-foreground">{t.customer}{t.contractStatus === "expired" ? " · expired" : t.contractStatus === "terminated" ? " · terminated" : ""}</div>
                      </td>
                      <td className="px-3 py-2">{formatDate(t.lastDay)}</td>
                      <td className="px-3 py-2 text-right">{formatCurrency(t.depositHeld)}</td>
                      <td className="px-3 py-2">
                        {t.steps.length === 0
                          ? <span className="text-muted-foreground">In notice until the last day</span>
                          : t.steps.map((s) => <div key={s.key}>{STEP_NUMBER[s.key]} · {EXIT_STEP_TITLES[s.key]}</div>)}
                      </td>
                      <td className="px-3 py-2 text-xs">{t.steps.map((s) => <div key={s.key}>{s.waitingOn}</div>)}</td>
                      <td className="px-3 py-2 text-right">
                        {t.steps.map((s) => (
                          <div key={s.key} className={s.overdue ? "font-semibold text-red-700" : ""}>{s.days}</div>
                        ))}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Button asChild size="sm" variant={data.mine.includes(t.exitId) ? "default" : "outline"}>
                          <Link href={`/contracts/${t.contractId}/exit`}>Open exit</Link>
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">
        A step turns red after {EXIT_STEP_OVERDUE_DAYS} days. Overdue steps go to managers in the daily digest. The exit page has the full detail; this list is a summary.
      </p>
    </div>
  );
}
