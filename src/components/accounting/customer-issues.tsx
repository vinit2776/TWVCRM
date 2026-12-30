"use client";

/** The "Issues" tab: tasks and invoice queries for this customer, open ones first. */

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import type { CustomerIssue } from "@/lib/collection-issues";
import { formatDate } from "@/lib/utils";

const STATUS_STYLE = {
  open: "border-amber-200 bg-amber-50 text-amber-800",
  done: "border-emerald-200 bg-emerald-50 text-emerald-700",
};
const statusLabel = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

export function CustomerIssues({ issues }: { issues: CustomerIssue[] }) {
  if (issues.length === 0) return <p className="text-sm text-muted-foreground">No tasks or queries for this customer.</p>;

  return (
    <>
      {[true, false].map((open) => {
        const list = issues.filter((i) => i.open === open);
        if (list.length === 0) return null;
        return (
          <section key={String(open)} className="mb-4">
            <h3 className="mb-1.5 text-xs font-bold uppercase tracking-wide text-muted-foreground">{open ? "Open" : "Closed"}</h3>
            <ul className="space-y-2">
              {list.map((i) => (
                <li key={i.id} className="rounded-lg border p-3 text-sm">
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 font-semibold line-clamp-3 [overflow-wrap:anywhere]">{i.title}</span>
                    <Badge variant="outline" className={`shrink-0 text-[10px] ${open ? STATUS_STYLE.open : STATUS_STYLE.done}`}>{statusLabel(i.status)}</Badge>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {i.reference} · {i.callId ? "Payment call · " : ""}{formatDate(i.createdAt)}
                  </div>
                  {i.assignee && <div className="text-xs text-muted-foreground">With {i.assignee}</div>}
                  <Link href={i.href} className="mt-1 inline-flex min-h-9 items-center text-xs font-semibold text-teal-700 hover:underline">
                    Open {i.type}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}
