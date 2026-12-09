"use client";

import { AwaitingInvoiceList } from "@/components/aggregators/billing/awaiting-invoice";
import { BillingProfileSummary, OnScreenLedger } from "@/components/aggregators/billing/profile-and-ledger";
import { PartyReceiptPanel } from "@/components/billing/party-receipt-panel";
import { useCurrentUser } from "@/providers/current-user-provider";
import { canRecordPayments } from "@/lib/constants";
import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { BillingSummary, ReminderHistoryGroup } from "@/lib/vo-billing-summary";
import type { VoInvoiceRow } from "@/lib/vo-invoices-server";
import type { VoInvoiceStatus } from "@/lib/vo-invoice-status";

type Summary = BillingSummary & { invoices: VoInvoiceRow[]; reminders: ReminderHistoryGroup[] };

const STATUS_LABELS: Record<VoInvoiceStatus, string> = {
  unsent: "Not sent", unpaid: "Unpaid", partial: "Part paid", overdue: "Overdue",
  paid: "Paid", written_off: "Written off", cancelled: "Cancelled",
};
const STATUS_COLORS: Record<VoInvoiceStatus, string> = {
  unsent: "text-amber-700", unpaid: "", partial: "text-blue-700", overdue: "text-red-700",
  paid: "text-green-700", written_off: "text-muted-foreground", cancelled: "text-muted-foreground line-through",
};

function Tile({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="rounded-md border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-xl font-semibold">{formatCurrency(value)}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Read-only money position of one aggregator: what it has been billed and what it still owes. */
export function AggregatorBillingSummary({ aggregatorId }: { aggregatorId: string }) {
  const { user } = useCurrentUser();
  const [reload, setReload] = useState(0);
  const [data, setData] = useState<Summary | null>(null);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const res = await fetch(`/api/aggregators/${aggregatorId}/billing-summary`);
        if (res.status === 403) { if (live) setDenied(true); return; }
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Could not load the billing summary");
        if (live) setData(json.data);
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : "Could not load the billing summary");
      }
    })();
    return () => { live = false; };
  }, [aggregatorId, reload]);

  if (denied) return <p className="rounded-md border p-4 text-sm text-muted-foreground">Billing figures are visible to Admin, Manager, Accounts and Sales.</p>;
  if (error) return <p className="rounded-md border p-4 text-sm text-red-600">{error}</p>;
  if (!data) return <p className="text-sm text-muted-foreground">Loading billing figures…</p>;

  const { tiles, ageing, credit, hold, invoices, reminders } = data;
  const sorted = [...invoices].sort((a, b) => b.invoice_date.localeCompare(a.invoice_date));

  return (
    <div className="space-y-4">
      <BillingProfileSummary aggregatorId={aggregatorId} />
      <div className="flex flex-wrap justify-end gap-2">
        {canRecordPayments(user?.role) && (
          <PartyReceiptPanel
            party={{ aggregator_id: aggregatorId }}
            partyName="this partner"
            onRecorded={() => setReload((n) => n + 1)}
          />
        )}
        <Button asChild variant="outline" size="sm">
          <a href={`/api/aggregators/${aggregatorId}/statement-of-account`}><Download className="mr-2 h-4 w-4" />Statement of account</a>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link href={`/aggregators/reminders?party=${encodeURIComponent(`agg:${aggregatorId}`)}`}>Payment reminder</Link>
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Billed" value={tiles.billed} />
        <Tile label="Received" value={tiles.received} hint={tiles.tds > 0 ? `plus TDS ${formatCurrency(tiles.tds)}` : undefined} />
        <Tile label="Outstanding" value={tiles.outstanding} hint="Sent invoices only" />
        <Tile label="Overdue" value={tiles.overdue} />
      </div>

      {(tiles.unsentCount > 0 || hold.onHoldInvoices > 0) && (
        <p className="text-sm text-amber-700">
          {tiles.unsentCount > 0 && `${tiles.unsentCount} invoice${tiles.unsentCount === 1 ? "" : "s"} (${formatCurrency(tiles.unsentAmount)}) not sent yet. `}
          {hold.onHoldInvoices > 0 && `${hold.onHoldInvoices} on hold and not chased.`}
        </p>
      )}

      {credit && (
        <div className="rounded-md border p-3">
          <div className="flex justify-between text-xs">
            <span className="text-muted-foreground">Credit limit used</span>
            <span>{formatCurrency(credit.outstanding)} of {formatCurrency(credit.limit)} ({credit.percent}%)</span>
          </div>
          <div className="mt-1 h-2 rounded bg-muted">
            <div className={`h-2 rounded ${credit.overLimit ? "bg-red-600" : "bg-[#015E65]"}`} style={{ width: `${Math.min(100, credit.percent)}%` }} />
          </div>
          {credit.overLimit && (
            <p className="mt-1 flex items-center gap-1 text-xs text-amber-700"><AlertTriangle className="h-3.5 w-3.5" />Over the credit limit. This is a warning only.</p>
          )}
        </div>
      )}

      <div className="rounded-md border p-3">
        <p className="mb-2 text-xs text-muted-foreground">Ageing by due date (the statement of account ages from the invoice date)</p>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
          {ageing.map((b) => (
            <div key={b.key}>
              <p className="text-xs text-muted-foreground">{b.label}</p>
              <p className="text-sm font-medium">{formatCurrency(b.amount)}</p>
              <p className="text-xs text-muted-foreground">{b.count} invoice{b.count === 1 ? "" : "s"}</p>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-md border">
        <p className="border-b bg-muted/30 p-3 text-sm font-medium">Invoices ({invoices.length})</p>
        {sorted.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">Nothing has been billed to this aggregator.</p>
        ) : (
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50 text-left">
                  <th className="px-3 py-2 font-medium">Invoice</th>
                  <th className="px-3 py-2 font-medium">Case / customer</th>
                  <th className="px-3 py-2 font-medium">Due</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 text-right font-medium">Amount</th>
                  <th className="px-3 py-2 text-right font-medium">Balance</th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => (
                  <tr key={r.id} className="border-b last:border-0">
                    <td className="px-3 py-2 font-mono text-xs">{r.gst_invoice_number ?? r.statement_number ?? "—"}</td>
                    <td className="px-3 py-2">
                      {r.case_id ? <Link className="hover:underline" href={`/cases/${r.case_id}`}>{r.case_number} · {r.client_name}</Link> : "Consolidated invoice"}
                    </td>
                    <td className="px-3 py-2">{r.due_date ? formatDate(r.due_date) : "—"}</td>
                    <td className="px-3 py-2">
                      <span className={STATUS_COLORS[r.state.status]}>{STATUS_LABELS[r.state.status]}</span>
                      {r.on_hold && <Badge variant="outline" className="ml-2 text-xs">On hold</Badge>}
                    </td>
                    <td className="px-3 py-2 text-right">{formatCurrency(r.state.billed)}</td>
                    <td className="px-3 py-2 text-right font-medium">{r.state.status === "cancelled" || r.state.status === "written_off" ? "—" : formatCurrency(r.state.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="rounded-md border">
        <p className="border-b bg-muted/30 p-3 text-sm font-medium">Reminders sent ({reminders.length})</p>
        {reminders.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">No reminder has been sent for these invoices.</p>
        ) : (
          <ul className="max-h-64 divide-y overflow-auto text-sm">
            {reminders.map((g, i) => (
              <li key={i} className="px-3 py-2">
                <span className="font-medium">{formatDate(g.sent_at)}</span> · {g.stage_label} · {g.channel} to {g.recipient}
                {g.status !== "sent" && <span className="ml-2 text-red-700">{g.status}{g.error ? `: ${g.error}` : ""}</span>}
                <p className="text-xs text-muted-foreground">{g.invoices.join(", ")}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
      <AwaitingInvoiceList aggregatorId={aggregatorId} onRaised={() => setReload((n) => n + 1)} />
      <OnScreenLedger aggregatorId={aggregatorId} />
    </div>
  );
}
