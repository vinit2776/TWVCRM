"use client";

import { useState } from "react";
import Link from "next/link";
import { FileDown, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { depositReceiptHref } from "@/lib/deposit-receipt-files";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { DepositReceivedRow } from "@/lib/deposits-received";

const PAGE_SIZE = 20;
const KIND_LABELS = { deposit: "Security deposit", part: "Deposit part", topup: "Top-up" } as const;

/** The "Deposits received" list on the Paid tab. */
export function DepositsReceivedPanel({ rows, loading, searching }: {
  rows: DepositReceivedRow[]; loading: boolean; searching: boolean;
}) {
  const [shown, setShown] = useState(PAGE_SIZE);

  if (loading) {
    return <div className="p-8 text-center text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin inline mr-2" /> Loading…</div>;
  }
  if (rows.length === 0) {
    return (
      <div className="p-12 text-center text-muted-foreground">
        {searching ? "No deposits match this search." : "No deposits have been received yet."}
      </div>
    );
  }

  const visible = rows.slice(0, shown);
  return (
    <div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-xs uppercase text-gray-600 border-b">
            <tr>
              <th className="px-4 py-3 text-left">Proposal / Customer</th>
              <th className="px-4 py-3 text-left">Type</th>
              <th className="px-4 py-3 text-left">Received</th>
              <th className="px-4 py-3 text-right">Amount</th>
              <th className="px-4 py-3 text-left">Mode / Reference</th>
              <th className="px-4 py-3 text-left">Recorded by</th>
              <th className="px-4 py-3 text-left">Tally receipt</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {visible.map((r) => (
              <tr key={`${r.kind}-${r.id}`} className="hover:bg-gray-50">
                <td className="px-4 py-3">
                  <Link href={r.href} className="font-medium text-teal-700 hover:underline">
                    {r.proposal_number ?? r.contract_number ?? "Open"}
                  </Link>
                  <div className="text-xs text-muted-foreground">{r.party_name}</div>
                </td>
                <td className="px-4 py-3 whitespace-nowrap"><Badge variant="outline" className="text-[10px]">{KIND_LABELS[r.kind]}</Badge></td>
                <td className="px-4 py-3 whitespace-nowrap text-xs">{r.received_at ? formatDate(r.received_at) : "Not on file"}</td>
                <td className="px-4 py-3 text-right whitespace-nowrap font-semibold text-teal-700">
                  {r.amount == null ? "Not on file" : formatCurrency(r.amount)}
                </td>
                <td className="px-4 py-3 text-xs">
                  <span className="capitalize">{r.mode ? r.mode.replace(/_/g, " ") : "—"}</span>
                  {r.reference && <div className="text-muted-foreground font-mono break-all">{r.reference}</div>}
                </td>
                <td className="px-4 py-3 text-xs">{r.recorded_by ?? "—"}</td>
                <td className="px-4 py-3 text-xs whitespace-nowrap">
                  {r.has_receipt ? (
                    <a href={depositReceiptHref(r.kind, r.id)} className="text-teal-700 hover:underline inline-flex items-center gap-1">
                      Download <FileDown className="h-3 w-3" />
                    </a>
                  ) : (
                    <span className="text-muted-foreground">Not uploaded yet</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex justify-center py-5">
        {shown < rows.length ? (
          <Button variant="outline" onClick={() => setShown(shown + PAGE_SIZE)}>Load 20 more</Button>
        ) : (
          <span className="text-xs text-muted-foreground">All {rows.length} deposit{rows.length === 1 ? "" : "s"} shown.</span>
        )}
      </div>
    </div>
  );
}
