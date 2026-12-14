"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, WifiOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { ReconFinding, ReconFindingKind, ReconResult } from "@/lib/tally-reconciliation";

interface Payload extends ReconResult {
  window_start: string;
  voucher_counts: { sales: number; receipt: number; credit_note: number };
  freshness: {
    bridge_online: boolean;
    tally_connected: boolean;
    bridge_version: string | null;
    company: string | null;
    bridge_last_seen_at: string | null;
    last_voucher_sync_at: string | null;
  };
}

const KIND_LABEL: Record<ReconFindingKind, string> = {
  invoice_missing_in_tally: "Invoice not in Tally",
  invoice_amount_mismatch: "Invoice amount differs",
  payment_missing_in_tally: "Payment not in Tally",
  payment_amount_mismatch: "Payment amount differs",
  paid_without_tally_invoice: "Paid, no Tally invoice",
  tally_only_invoice: "In Tally, not in CRM",
  tally_only_receipt: "Receipt not linked to CRM",
};

const SEVERITY_CLASS = {
  high: "bg-red-100 text-red-700 hover:bg-red-100",
  medium: "bg-amber-100 text-amber-800 hover:bg-amber-100",
  low: "bg-slate-100 text-slate-700 hover:bg-slate-100",
} as const;

function ago(iso: string | null): string {
  if (!iso) return "never";
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

export function TallyReconciliationClient() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState<ReconFindingKind | "all">("all");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/accounting/tally-reconciliation");
      if (!res.ok) throw new Error(res.status === 403 ? "You do not have access to this page." : "Could not load the reconciliation.");
      setData((await res.json()) as Payload);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the reconciliation.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const counts = useMemo(() => {
    const c: Partial<Record<ReconFindingKind, number>> = {};
    for (const f of data?.findings ?? []) c[f.kind] = (c[f.kind] ?? 0) + 1;
    return c;
  }, [data]);

  const shown: ReconFinding[] = useMemo(
    () => (data?.findings ?? []).filter((f) => kind === "all" || f.kind === kind),
    [data, kind],
  );

  if (loading && !data) {
    return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Checking against Tally…</div>;
  }
  if (error) return <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">{error}</div>;
  if (!data) return null;

  const f = data.freshness;
  const stale = !f.bridge_online || !f.tally_connected;
  const noSales = data.voucher_counts.sales === 0;

  return (
    <div className="space-y-5">
      {/* Freshness: results are only as good as the last Tally sync */}
      <div className={`rounded-lg border p-4 text-sm ${stale ? "border-red-200 bg-red-50 text-red-900" : "border-green-200 bg-green-50 text-green-900"}`}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-start gap-2">
            {stale ? <WifiOff className="h-4 w-4 mt-0.5" /> : <CheckCircle2 className="h-4 w-4 mt-0.5" />}
            <div>
              <p className="font-medium">
                {!f.bridge_online
                  ? "Tally bridge is offline"
                  : !f.tally_connected
                    ? "Bridge is running but cannot reach Tally"
                    : `Connected to ${f.company ?? "Tally"}`}
              </p>
              <p className="text-xs mt-0.5 opacity-90">
                Last Tally sync: {ago(f.last_voucher_sync_at)} · bridge last seen {ago(f.bridge_last_seen_at)}
                {f.bridge_version ? ` · v${f.bridge_version}` : ""}.
                {stale && " Findings below may be out of date until Tally is reachable again."}
              </p>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </Button>
        </div>
      </div>

      {noSales && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-medium flex items-center gap-1.5"><AlertTriangle className="h-4 w-4" /> No sales invoices from Tally yet</p>
          <p className="text-xs mt-1">
            The bridge has not mirrored any Tally invoices for this period, so every CRM invoice would look missing.
            Invoice findings are unreliable until the updated bridge (v1.4.2 or later) is running on the Tally machine.
          </p>
        </div>
      )}

      {/* Summary */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label="Statements checked" value={data.summary.statements_checked} />
        <Stat label="Invoices matched in Tally" value={data.summary.invoices_matched} tone="ok" />
        <Stat label="Payments matched in Tally" value={data.summary.payments_matched} tone="ok" />
        <Stat label="Needs attention" value={data.summary.findings} tone={data.summary.findings ? "bad" : "ok"} />
      </div>
      <p className="text-xs text-muted-foreground">
        Covers Tally vouchers dated from {formatDate(data.window_start)} ({data.voucher_counts.sales} sales, {data.voucher_counts.receipt} receipts,{" "}
        {data.voucher_counts.credit_note} credit notes mirrored).
        {data.summary.outside_window > 0 && ` ${data.summary.outside_window} older item(s) fall outside this window and are not judged.`}
      </p>

      {/* Filter */}
      <div className="flex flex-wrap gap-2">
        <FilterChip active={kind === "all"} onClick={() => setKind("all")}>All ({data.summary.findings})</FilterChip>
        {(Object.keys(KIND_LABEL) as ReconFindingKind[]).filter((k) => counts[k]).map((k) => (
          <FilterChip key={k} active={kind === k} onClick={() => setKind(k)}>{KIND_LABEL[k]} ({counts[k]})</FilterChip>
        ))}
      </div>

      {shown.length === 0 ? (
        <div className="rounded-lg border p-8 text-center text-sm text-muted-foreground">
          {data.summary.findings === 0 ? "Everything checked lines up with Tally." : "No findings of this type."}
        </div>
      ) : (
        <div className="rounded-lg border overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th className="text-left font-medium px-3 py-2">Issue</th>
                <th className="text-left font-medium px-3 py-2">Customer</th>
                <th className="text-left font-medium px-3 py-2">Invoice</th>
                <th className="text-right font-medium px-3 py-2">CRM</th>
                <th className="text-right font-medium px-3 py-2">Tally</th>
                <th className="text-left font-medium px-3 py-2">Date</th>
                <th className="text-left font-medium px-3 py-2">Detail</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r, i) => (
                <tr key={`${r.kind}-${r.statement_id ?? r.invoice_number ?? i}-${i}`} className="border-t align-top">
                  <td className="px-3 py-2 whitespace-nowrap">
                    <Badge className={SEVERITY_CLASS[r.severity]}>{KIND_LABEL[r.kind]}</Badge>
                  </td>
                  <td className="px-3 py-2">{r.customer ?? "—"}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {r.statement_id ? (
                      <Link href={`/billing?statement=${r.statement_id}`} className="text-primary underline underline-offset-2">
                        {r.invoice_number ?? r.statement_number ?? "Open"}
                      </Link>
                    ) : (r.invoice_number ?? "—")}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.crm_amount == null ? "—" : formatCurrency(r.crm_amount)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.tally_amount == null ? "—" : formatCurrency(r.tally_amount)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{r.date ? formatDate(r.date) : "—"}</td>
                  <td className="px-3 py-2 text-xs text-muted-foreground min-w-[16rem]">{r.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "ok" | "bad" }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`text-2xl font-semibold tabular-nums ${tone === "bad" ? "text-red-600" : tone === "ok" ? "text-green-700" : ""}`}>{value}</p>
    </div>
  );
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`px-3 py-1 rounded-full border text-xs transition-colors ${active ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted"}`}
    >
      {children}
    </button>
  );
}
