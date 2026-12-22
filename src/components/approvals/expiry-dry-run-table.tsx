import Link from "next/link";
import { formatCurrency } from "@/lib/utils";
import type { WaitingItem } from "@/lib/waiting-for-me-types";

const DAY_MS = 24 * 60 * 60 * 1000;
const fmt = (iso: string) =>
  new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/** Items grouped by kind, with a count and the total amount where the kind carries one. Read-only. */
export function ExpiryDryRunTable({ items, now, empty }: { items: WaitingItem[]; now: number; empty: string }) {
  if (items.length === 0) return <p className="rounded-lg border bg-card px-4 py-6 text-center text-sm text-muted-foreground">{empty}</p>;

  const groups = new Map<string, WaitingItem[]>();
  for (const i of items) groups.set(i.label, [...(groups.get(i.label) ?? []), i]);
  const sorted = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);

  return (
    <div className="space-y-4">
      {sorted.map(([label, rows]) => {
        const withAmount = rows.filter((r) => r.amount != null);
        const total = withAmount.reduce((s, r) => s + (r.amount ?? 0), 0);
        return (
          <section key={label} className="overflow-hidden rounded-xl border bg-card">
            <header className="flex items-baseline justify-between gap-3 border-b bg-slate-50 px-4 py-2">
              <h3 className="text-sm font-semibold">
                {label} <span className="font-normal text-muted-foreground">· {rows.length}</span>
              </h3>
              {withAmount.length > 0 && <span className="text-sm font-semibold tabular-nums">{formatCurrency(total)}</span>}
            </header>
            <table className="w-full text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 font-medium">Request</th>
                  <th className="px-4 py-2 font-medium">Asked by</th>
                  <th className="px-4 py-2 font-medium">Sent</th>
                  <th className="px-4 py-2 text-right font-medium">Waiting</th>
                  <th className="px-4 py-2 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((r) => {
                  const sent = r.clock_at ?? r.created_at;
                  return (
                    <tr key={r.id}>
                      <td className="max-w-[22rem] truncate px-4 py-2">
                        <Link href={r.link} className="font-medium text-primary hover:underline">{r.title.replace(/ — approval needed$/, "")}</Link>
                        <span className="text-muted-foreground"> · {r.subtitle}</span>
                      </td>
                      <td className="px-4 py-2 text-muted-foreground">{r.requested_by ?? "—"}</td>
                      <td className="px-4 py-2 text-muted-foreground">{fmt(sent)}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{Math.floor((now - new Date(sent).getTime()) / DAY_MS)} d</td>
                      <td className="px-4 py-2 text-right tabular-nums">{r.amount != null ? formatCurrency(r.amount) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        );
      })}
    </div>
  );
}
