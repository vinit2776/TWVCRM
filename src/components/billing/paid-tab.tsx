"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { PaidStatementsPanel } from "@/components/billing/paid-statements-panel";
import { DepositsReceivedPanel } from "@/components/billing/deposits-received-panel";
import type { DepositReceivedRow } from "@/lib/deposits-received";

/** Paid money on Accounts Receivable: invoices settled, and deposits received. */
export function PaidTab({ search, onOpenHistory }: {
  search: string;
  onOpenHistory: (row: { id: string; statement_number: string }) => void;
}) {
  const [view, setView] = useState<"invoices" | "deposits">("invoices");
  const [deposits, setDeposits] = useState<DepositReceivedRow[] | null>(null);

  // Loaded up front so the button can say how many match the search.
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/accounting/receivables/deposits-received?search=${encodeURIComponent(search.trim())}`);
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Could not load the deposits");
        if (!cancelled) setDeposits(json.rows);
      } catch (e) {
        if (!cancelled) { setDeposits([]); toast.error(e instanceof Error ? e.message : "Could not load the deposits"); }
      }
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [search]);

  return (
    <div>
      <div className="flex flex-wrap gap-2 border-b px-4 py-3">
        <Button size="sm" variant={view === "invoices" ? "default" : "outline"} onClick={() => setView("invoices")}>
          Invoices
        </Button>
        <Button size="sm" variant={view === "deposits" ? "default" : "outline"} onClick={() => setView("deposits")}>
          Deposits received{deposits ? ` (${deposits.length})` : ""}
        </Button>
      </div>
      {view === "invoices"
        ? <PaidStatementsPanel search={search} onOpenHistory={onOpenHistory} />
        : <DepositsReceivedPanel key={search} rows={deposits ?? []} loading={deposits === null} searching={!!search.trim()} />}
    </div>
  );
}
