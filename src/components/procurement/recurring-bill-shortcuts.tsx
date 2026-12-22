"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, ChevronRight, Clock, Repeat } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatCurrency, formatDate } from "@/lib/utils";
import { recordBillHref, type RecurringAccountRow } from "@/lib/procurement/recurring-due";

/** Pre-approved accounts; stays empty for roles that can't record bills, so the shortcuts simply don't show. */
export function useRecurringAccounts() {
  const [rows, setRows] = useState<RecurringAccountRow[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/procurement/recurring-accounts")
      .then((r) => (r.ok ? r.json() : { data: [] }))
      .then((j) => { if (!cancelled) setRows(j.data ?? []); })
      .catch(() => { if (!cancelled) setRows([]); });
    return () => { cancelled = true; };
  }, []);
  return rows;
}

function lastBillText(row: RecurringAccountRow) {
  return row.last_amount != null && row.last_invoice_date
    ? `Last bill ${formatCurrency(row.last_amount)}, ${formatDate(row.last_invoice_date)}`
    : "No bill recorded yet";
}

/**
 * "Is this a recurring bill?" card for the request and new-bill pages. Repeat bills are
 * recorded straight from the account, with no new request.
 */
export function RecurringBillCard({ context }: { context: "request" | "bill" }) {
  const rows = useRecurringAccounts();
  const [open, setOpen] = useState(false);
  if (!rows || rows.length === 0) return null;

  return (
    <div className="rounded-xl border border-blue-200 bg-blue-50 p-4 text-blue-900">
      <div className="flex items-start gap-3">
        <Repeat className="mt-0.5 h-5 w-5 shrink-0 text-blue-600" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Is this a recurring bill?</p>
          <p className="text-sm text-blue-800">
            {context === "request"
              ? "Phone, internet or rent you've already set up needs no new request. Record the bill directly."
              : "Phone, internet or rent: pick the account and skip the rest."}
          </p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? "Hide accounts" : "Yes, pick account"}
        </Button>
      </div>
      {open && (
        <ul className="mt-3 divide-y rounded-lg border bg-background text-foreground">
          {rows.map((row) => (
            <li key={row.account_id}>
              <Link href={recordBillHref(row)} className="flex items-center gap-3 px-3 py-2.5 hover:bg-muted/50">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{row.account_label}</p>
                  <p className="text-xs text-muted-foreground">{row.vendor_name} · {row.account_number} · {lastBillText(row)}</p>
                </div>
                <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {open && context === "bill" && (
        <p className="mt-2 text-xs text-blue-800">Account not listed? Raise a material request to add it. A one-off bill can be filled in below.</p>
      )}
    </div>
  );
}

/** Months between a date and now, for "4 months ago" on a stale account. */
function monthsAgo(date: string): number {
  const d = new Date(date);
  const now = new Date();
  return (now.getFullYear() - d.getFullYear()) * 12 + (now.getMonth() - d.getMonth());
}

/** Checklist of recurring accounts: what has arrived this cycle and what still needs a bill. */
export function RecurringDueCard({ showManage = false }: { showManage?: boolean }) {
  const rows = useRecurringAccounts();
  if (!rows || rows.length === 0) return null;
  const dueCount = rows.filter((r) => r.state === "due").length;

  return (
    <div className="rounded-xl border bg-card p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium">Recurring bills this cycle</p>
        <div className="flex items-center gap-3">
          <span className={`rounded-md px-2 py-0.5 text-xs ${dueCount ? "bg-amber-100 text-amber-800" : "bg-green-100 text-green-800"}`}>
            {dueCount ? `${rows.length - dueCount} of ${rows.length} received` : "All received"}
          </span>
          {showManage && (
            <Link href="/procurement/pre-approvals" className="text-xs text-blue-700 hover:underline">Manage</Link>
          )}
        </div>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Bills for these accounts skip approval and go straight to Accounts when the invoice shows the account number and the amount is within the limits.
      </p>
      <ul className="mt-2 divide-y">
        {rows.map((row) => {
          const stale = row.state === "due" && row.last_invoice_date ? monthsAgo(row.last_invoice_date) : 0;
          return (
            <li key={row.account_id} className="flex items-center gap-3 py-2.5">
              {row.state === "received"
                ? <CheckCircle2 className="h-4 w-4 shrink-0 text-green-600" aria-hidden />
                : <Clock className="h-4 w-4 shrink-0 text-amber-600" aria-hidden />}
              <div className="min-w-0 flex-1">
                <p className="text-sm">{row.vendor_name} · {row.account_label}</p>
                <p className="text-xs text-muted-foreground">
                  {lastBillText(row)}{stale >= 2 ? ` · ${stale} months ago` : ""}
                </p>
              </div>
              <span className={`shrink-0 text-xs font-medium ${row.state === "received" ? "text-green-700" : "text-amber-700"}`}>
                {row.state === "received" ? "Received" : "Due"}
              </span>
              {row.state === "due" && (
                <Button asChild size="sm" variant="outline">
                  <Link href={recordBillHref(row)}>Record bill</Link>
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
