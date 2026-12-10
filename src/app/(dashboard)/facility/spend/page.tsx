"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { formatCurrency } from "@/lib/utils";
import { cn } from "@/lib/utils";

interface Totals { awaiting: number; approved: number; to_repay: number; paid: number; count: number; rejected: number }
interface Stuck {
  pr_id: string; pr_number: string; issue_id: string; issue_number: string | null; title: string | null; centre: string;
  amount: number; label: string; days: number; overdue: boolean; waiting_on: string; next_step: string; contacts: string[];
}
interface Report { month: string; centres: { name: string; totals: Totals }[]; totals: Totals; stuck: Stuck[] }

const COLUMNS: { key: keyof Totals; label: string; hint: string }[] = [
  { key: "awaiting", label: "Awaiting approval", hint: "Asked for, nobody has decided yet" },
  { key: "approved", label: "Approved, not paid", hint: "Approved; the bill or payment is still to come" },
  { key: "to_repay", label: "Staff to be repaid", hint: "A staff member paid from their own pocket" },
  { key: "paid", label: "Paid", hint: "Vendor bill paid, staff repaid, or recorded as paid" },
];

const monthNow = () => new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 7);

function sum(t: Totals) {
  return t.awaiting + t.approved + t.to_repay + t.paid;
}

export default function TaskSpendPage() {
  const [month, setMonth] = useState(monthNow());
  const [report, setReport] = useState<Report | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "denied" | "not_set_up" | "error">("loading");

  const load = useCallback(async (m: string) => {
    setState("loading");
    const res = await fetch(`/api/facility/spend/totals?month=${m}`);
    if (res.status === 403) return setState("denied");
    if (!res.ok) return setState("error");
    const json = await res.json();
    if (json.not_set_up) return setState("not_set_up");
    setReport(json.data);
    setState("ok");
  }, []);
  useEffect(() => { load(month); }, [load, month]);

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Task spend</h1>
          <p className="text-sm text-muted-foreground">Money asked for on tasks and work orders, by centre, and what is stuck right now.</p>
        </div>
        <div className="space-y-1">
          <label htmlFor="spend-month" className="text-xs text-muted-foreground">Month</label>
          <Input id="spend-month" type="month" className="w-44" value={month} max={monthNow()} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </div>
      </div>

      {state === "loading" && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>}
      {state === "denied" && <p className="text-sm">Only admin, manager, accounts and office admin can see task spend totals.</p>}
      {state === "not_set_up" && <p className="text-sm">Task spend is not set up on this system yet.</p>}
      {state === "error" && <p className="text-sm text-red-700">Could not load. Try again in a moment.</p>}

      {state === "ok" && report && (
        <>
          <Card className="p-4 space-y-2">
            <div className="text-sm font-semibold">By centre · {report.month}</div>
            <p className="text-xs text-muted-foreground">
              Each spend counts in the month it was asked for (a past payment counts in the month it was paid). Rejected and withdrawn spends are not counted.
            </p>
            {report.centres.length === 0 ? (
              <p className="text-sm text-muted-foreground">No spend on any task this month.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs text-muted-foreground">
                      <th className="py-1 pr-3 font-medium">Centre</th>
                      {COLUMNS.map((c) => <th key={c.key} title={c.hint} className="py-1 px-2 text-right font-medium">{c.label}</th>)}
                      <th className="py-1 px-2 text-right font-medium">Total</th>
                      <th className="py-1 pl-2 text-right font-medium">Spends</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.centres.map((c) => (
                      <tr key={c.name} className="border-b last:border-0">
                        <td className="py-1.5 pr-3">{c.name}</td>
                        {COLUMNS.map((col) => <td key={col.key} className="py-1.5 px-2 text-right tabular-nums">{formatCurrency(c.totals[col.key])}</td>)}
                        <td className="py-1.5 px-2 text-right font-medium tabular-nums">{formatCurrency(sum(c.totals))}</td>
                        <td className="py-1.5 pl-2 text-right tabular-nums">{c.totals.count}{c.totals.rejected ? ` (+${c.totals.rejected} rejected)` : ""}</td>
                      </tr>
                    ))}
                    <tr className="font-semibold">
                      <td className="py-1.5 pr-3">All centres</td>
                      {COLUMNS.map((col) => <td key={col.key} className="py-1.5 px-2 text-right tabular-nums">{formatCurrency(report.totals[col.key])}</td>)}
                      <td className="py-1.5 px-2 text-right tabular-nums">{formatCurrency(sum(report.totals))}</td>
                      <td className="py-1.5 pl-2 text-right tabular-nums">{report.totals.count}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card className="p-4 space-y-2">
            <div className="text-sm font-semibold">Stuck right now <span className="font-normal text-muted-foreground">· {report.stuck.length}</span></div>
            <p className="text-xs text-muted-foreground">
              Every spend waiting on someone, whatever month it was raised in. “Overdue” means it has waited past its quiet period, so a reminder goes to the people named
              (approval 1 day, then the admins at 2; bill to add 3 days after the task is resolved; bill to approve or pay 1; staff claim 2). It leaves this list on its own once the step is done.
            </p>
            {report.stuck.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing is waiting. Every spend is either done or has not been raised.</p>
            ) : (
              <div className="divide-y text-sm">
                {report.stuck.map((s) => (
                  <div key={s.pr_id} className="py-2 space-y-0.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <Link href={`/facility/issues/${s.issue_id}?focus=spend`} className="font-mono text-xs underline">{s.issue_number}</Link>{" "}
                        <span className="font-medium">{s.title}</span>{" "}
                        <span className="text-xs text-muted-foreground">{s.centre} · {s.pr_number}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{formatCurrency(s.amount)}</span>
                        <span className={cn("rounded-full px-2 py-0.5 text-xs", s.overdue ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-800")}>
                          {s.days} day{s.days === 1 ? "" : "s"}{s.overdue ? " · overdue" : ""}
                        </span>
                      </div>
                    </div>
                    <div className="text-xs"><span className="font-medium">{s.label}.</span> Waiting on {s.waiting_on}{s.contacts.length ? ` (${s.contacts.join(", ")})` : ""}. Next: {s.next_step}</div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
