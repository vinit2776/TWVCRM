"use client";

import { Card, CardContent } from "@/components/ui/card";
import { isOpen, slipFigures } from "@/lib/petty-cash-slips";
import { formatCurrency } from "@/lib/utils";
import { useSlips } from "./shared";
import { SlipCard } from "./slip-card";

/** Everything the signed-in person has taken, and what they still have to send. */
export function MyCash() {
  const { data, loading, error, refetch } = useSlips("mine");
  if (error) return <p className="text-sm text-red-600">Could not load your petty cash: {error}</p>;
  if (!data) return <div className="h-32 animate-pulse rounded-lg bg-muted" />;

  const figures = data.slips.map((s) => slipFigures(s, data.today));
  const toSend = figures.reduce((t, f) => t + f.toSend, 0);
  const withAccounts = data.slips.reduce((t, s, i) => t + (isOpen(s) ? figures[i].sent : 0), 0);
  const current = data.slips.filter((s) => isOpen(s) || s.status === "ready" || s.status === "waiting_admin");
  const past = data.slips.filter((s) => s.status === "cleared");

  return (
    <div className={`space-y-4 ${loading ? "opacity-60" : ""}`}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Card><CardContent className="pt-6">
          <p className="text-sm text-muted-foreground">You still need to send bills for</p>
          <p className="text-3xl font-bold">{formatCurrency(toSend)}</p>
        </CardContent></Card>
        <Card><CardContent className="pt-6">
          <p className="text-sm text-muted-foreground">Sent, waiting for Accounts</p>
          <p className="text-3xl font-bold text-blue-700">{formatCurrency(withAccounts)}</p>
        </CardContent></Card>
      </div>
      {current.length === 0 && (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
          You are not holding any company cash. When Accounts gives you some, it appears here.
        </CardContent></Card>
      )}
      {current.map((s) => <SlipCard key={s.id} slip={s} viewer={data.viewer} today={data.today} onChanged={refetch} mine />)}
      {past.length > 0 && (
        <details className="space-y-3">
          <summary className="cursor-pointer text-sm font-medium">Cleared slips ({past.length})</summary>
          {past.map((s) => <SlipCard key={s.id} slip={s} viewer={data.viewer} today={data.today} onChanged={refetch} mine />)}
        </details>
      )}
    </div>
  );
}
