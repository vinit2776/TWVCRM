"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Wallet } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { formatCurrency, formatDate } from "@/lib/utils";
import { RELEASE_STAGE_LABELS, type PendingRelease } from "@/lib/deposit-release-queue-types";

/** Finished contracts that still hold a deposit: the to-do list for releasing it. */
export function PendingReleasesCard() {
  const [rows, setRows] = useState<PendingRelease[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/deposit-releases/pending")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (!cancelled) setRows(j?.data ?? []); })
      .catch(() => { if (!cancelled) setRows([]); });
    return () => { cancelled = true; };
  }, []);

  if (!rows || rows.length === 0) return null;
  const total = rows.reduce((s, r) => s + r.held, 0);

  return (
    <Card className="border-amber-200 bg-amber-50/60">
      <CardContent className="space-y-2 p-4 text-sm">
        <div className="flex items-center gap-2 font-medium text-amber-900">
          <Wallet className="h-4 w-4" />
          Deposits to release ({rows.length}) · {formatCurrency(total)} held on finished contracts
        </div>
        <p className="text-xs text-amber-900/80">
          Release a deposit once its contract has ended. It is then free to refund, to map to a new contract, or to move to another customer.
        </p>
        <div className="divide-y rounded-md border border-amber-200 bg-white">
          {rows.map((r) => (
            <Link key={r.contractId} href={`/contracts/${r.contractId}`} className="flex items-center justify-between gap-3 px-3 py-2 hover:bg-muted/50">
              <span>
                <span className="font-medium">{r.customer}</span>
                <span className="ml-2 text-xs text-muted-foreground">
                  {r.contractNumber} · {r.status === "expired" ? "expired" : "terminated"}{r.endedOn ? ` ${formatDate(r.endedOn)}` : ""}
                </span>
              </span>
              <span className="flex items-center gap-3 text-xs">
                <span className="text-muted-foreground">{RELEASE_STAGE_LABELS[r.stage]}</span>
                <span className="font-medium tabular-nums">{formatCurrency(r.held)}</span>
              </span>
            </Link>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
