"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { useCurrentUser } from "@/providers/current-user-provider";
import { VO_INVOICE_STATUSES, type VoInvoiceStatus, type VoInvoiceTotals } from "@/lib/vo-invoice-status";
import type { VoInvoiceRow } from "@/lib/vo-invoices-server";
import { STATEMENT_PAYMENT_MODE_LABELS } from "@/lib/constants";
import { INVOICE_TYPE_LABELS, type InvoiceType } from "@/lib/invoice-type";
import { formatCurrency, formatDate } from "@/lib/utils";

const ViewStatementDialog = dynamic(
  () => import("@/components/billing/view-statement-dialog").then((m) => ({ default: m.ViewStatementDialog })),
  { ssr: false },
);

const STATUS_LABELS: Record<VoInvoiceStatus, string> = {
  unsent: "Not sent", unpaid: "Unpaid", partial: "Part paid", overdue: "Overdue",
  paid: "Paid", written_off: "Written off", cancelled: "Cancelled",
};

const STATUS_COLORS: Record<VoInvoiceStatus, string> = {
  unsent: "bg-slate-100 text-slate-700", unpaid: "bg-blue-100 text-blue-800", partial: "bg-amber-100 text-amber-800",
  overdue: "bg-red-100 text-red-800", paid: "bg-green-100 text-green-800",
  written_off: "bg-slate-100 text-slate-500", cancelled: "bg-slate-100 text-slate-500 line-through",
};

export default function VoInvoicesPage() {
  const { user } = useCurrentUser();
  const [rows, setRows] = useState<VoInvoiceRow[]>([]);
  const [totals, setTotals] = useState<VoInvoiceTotals | null>(null);
  const [pages, setPages] = useState(1);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [month, setMonth] = useState("");
  const [invoiceType, setInvoiceType] = useState("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);

  // Search waits for a pause in typing.
  useEffect(() => {
    const t = setTimeout(() => { setQuery(search); setPage(1); }, 400);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({ page: String(page), limit: "25" });
    if (status) params.set("status", status);
    if (month) params.set("month", month);
    if (invoiceType) params.set("invoice_type", invoiceType);
    if (query) params.set("q", query);
    const res = await fetch(`/api/vo-invoices?${params}`);
    const json = await res.json().catch(() => null);
    if (res.ok) {
      setRows(json.data);
      setTotals(json.totals);
      setPages(Math.max(1, json.pagination.totalPages));
      setError(null);
    } else {
      setError(res.status === 403 ? "Invoices are visible to Admin, Manager, Accounts and Sales." : json?.error || "Could not load invoices");
    }
    setLoading(false);
  }, [page, status, month, invoiceType, query]);

  useEffect(() => { void load(); }, [load]);

  const filter = (set: (v: string) => void) => (value: string) => { set(value); setPage(1); };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">Virtual Office invoices</h1>
          <p className="text-sm text-muted-foreground">Every case, renewal and partner invoice, with what has been received.</p>
        </div>
        <Button variant="outline" asChild><Link href="/aggregators">Aggregators</Link></Button>
      </div>

      {error ? (
        <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">{error}</CardContent></Card>
      ) : (
        <>
          {totals && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {([["Billed", totals.billed], ["Received", totals.received], ["TDS", totals.tds], ["Outstanding", totals.outstanding]] as const).map(([label, value]) => (
                <Card key={label}><CardContent className="py-3">
                  <p className="text-xs text-muted-foreground">{label}</p>
                  <p className="text-lg font-semibold tabular-nums">{formatCurrency(value)}</p>
                </CardContent></Card>
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Input className="max-w-xs" placeholder="Invoice, case or customer" aria-label="Search invoices" value={search} onChange={(e) => setSearch(e.target.value)} />
            <select className="h-9 rounded-md border bg-background px-2 text-sm" aria-label="Status" value={status} onChange={(e) => filter(setStatus)(e.target.value)}>
              <option value="">All statuses</option>
              {VO_INVOICE_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
            </select>
            <select className="h-9 rounded-md border bg-background px-2 text-sm" aria-label="Invoice type" value={invoiceType} onChange={(e) => filter(setInvoiceType)(e.target.value)}>
              <option value="">All invoice types</option>
              {Object.entries(INVOICE_TYPE_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <Input className="w-44" type="month" aria-label="Invoice month" value={month} onChange={(e) => filter(setMonth)(e.target.value)} />
          </div>

          <Card>
            <CardContent className="overflow-x-auto p-0">
              {loading ? (
                <div className="py-10 text-center"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></div>
              ) : rows.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">No invoices match.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead className="border-b text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="p-2" /><th className="p-2">Invoice</th><th className="p-2">Billed to</th><th className="p-2">Date</th>
                      <th className="p-2">Due</th><th className="p-2 text-right">Amount</th><th className="p-2 text-right">Balance</th><th className="p-2">Status</th><th className="p-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <Fragment key={r.id}>
                        <tr className="border-b align-top">
                          <td className="p-2">
                            <button type="button" aria-label={`Payments for ${r.statement_number}`} aria-expanded={expanded === r.id}
                              onClick={() => setExpanded(expanded === r.id ? null : r.id)}>
                              {expanded === r.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                            </button>
                          </td>
                          <td className="p-2">
                            <div className="font-mono text-xs">{r.statement_number}</div>
                            <div className="text-xs text-muted-foreground">
                              {r.case_id
                                ? <Link className="hover:underline" href={`/cases/${r.case_id}`}>{r.case_number} · {r.client_name}</Link>
                                : "Combined invoice"}
                              {r.invoice_type ? ` · ${INVOICE_TYPE_LABELS[r.invoice_type as InvoiceType] ?? r.invoice_type}` : ""}
                            </div>
                          </td>
                          <td className="p-2">{r.party.name}</td>
                          <td className="p-2 whitespace-nowrap">{formatDate(r.invoice_date)}</td>
                          <td className="p-2 whitespace-nowrap">{r.due_date ? formatDate(r.due_date) : "—"}</td>
                          <td className="p-2 text-right tabular-nums">{formatCurrency(r.total_amount)}</td>
                          <td className="p-2 text-right tabular-nums">{formatCurrency(r.state.balance)}</td>
                          <td className="p-2">
                            <span className={`rounded px-1.5 py-0.5 text-xs ${STATUS_COLORS[r.state.status]}`}>{STATUS_LABELS[r.state.status]}</span>
                            {r.on_hold && <span className="ml-1 text-xs text-amber-700">On hold</span>}
                          </td>
                          <td className="p-2"><Button size="sm" variant="ghost" onClick={() => setViewing(r.id)}>View</Button></td>
                        </tr>
                        {expanded === r.id && (
                          <tr className="border-b bg-muted/30">
                            <td />
                            <td className="p-2" colSpan={8}>
                              {r.payments.length === 0 ? (
                                <p className="text-xs text-muted-foreground">No payments recorded.</p>
                              ) : (
                                <ul className="space-y-0.5 text-xs">
                                  {r.payments.map((p, i) => (
                                    <li key={i}>
                                      {formatDate(p.payment_date)} · {formatCurrency(p.amount)}
                                      {p.tds_amount > 0 ? ` + TDS ${formatCurrency(p.tds_amount)}${p.tds_section ? ` (${p.tds_section})` : ""}` : ""}
                                      {p.payment_mode ? ` · ${STATEMENT_PAYMENT_MODE_LABELS[p.payment_mode] ?? p.payment_mode}` : ""}
                                      {p.payment_reference ? ` · ${p.payment_reference}` : ""}
                                      {p.recorded_by_name ? ` · by ${p.recorded_by_name}` : ""}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              )}
            </CardContent>
          </Card>

          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 text-sm">
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <span>Page {page} of {pages}</span>
              <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </>
      )}

      {viewing && (
        <ViewStatementDialog
          statementId={viewing}
          open
          onOpenChange={(open) => { if (!open) setViewing(null); }}
          onStatusChange={load}
          userRole={user?.role}
        />
      )}
    </div>
  );
}
