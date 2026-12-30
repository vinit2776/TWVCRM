"use client";

import { useEffect, useState } from "react";
import { Download, Receipt } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { ContractDepositReceipt } from "@/app/api/contracts/[id]/deposit-receipts/route";

/** Tally receipts of the customer's deposit money. Hidden when none has been received. */
export function ContractDepositReceipts({ contractId }: { contractId: string }) {
  const [rows, setRows] = useState<ContractDepositReceipt[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/contracts/${contractId}/deposit-receipts`)
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const j = await r.json();
        if (!cancelled) setRows(j.data || []);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [contractId]);

  if (!failed && rows.length === 0) return null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2">
          <Receipt className="h-4 w-4 text-muted-foreground" /> Deposit receipts
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {failed && <p className="text-sm text-amber-700">Receipts could not be loaded. Reload the page to try again.</p>}
        {rows.map((r) => (
          <div key={r.key} className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>
              {r.label}
              <span className="text-muted-foreground">
                {r.reference && ` · ${r.reference}`}
                {r.amount != null && ` · ${formatCurrency(r.amount)}`}
                {r.paid_at && ` · ${formatDate(r.paid_at)}`}
              </span>
            </span>
            {r.href ? (
              <Button variant="outline" size="sm" asChild>
                <a href={r.href}><Download className="h-3.5 w-3.5 mr-1.5" /> Download receipt</a>
              </Button>
            ) : (
              <span className="text-xs text-muted-foreground">Accounts has not uploaded the receipt yet</span>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
