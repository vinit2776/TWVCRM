"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useCurrentUser } from "@/providers/current-user-provider";
import { INVOICE_TYPE_LABELS } from "@/lib/invoice-type";
import type { AwaitingCase } from "@/lib/vo-awaiting-invoice";
import { formatCurrency } from "@/lib/utils";

const RAISE_ROLES = ["admin", "manager", "sales_rep", "office_admin"];

/**
 * Cases still to be invoiced, each raised on its own. A proforma is created but
 * not emailed (it is reviewed and sent from the case); a GST Direct case becomes
 * a request to accounts.
 */
export function AwaitingInvoiceList({ aggregatorId, onRaised }: { aggregatorId: string; onRaised: () => void }) {
  const { user } = useCurrentUser();
  const [rows, setRows] = useState<AwaitingCase[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/aggregators/${aggregatorId}/awaiting-invoice`);
    const json = await res.json().catch(() => null);
    setRows(res.ok ? json.data : null);
    setSelected(new Set());
  }, [aggregatorId]);

  useEffect(() => { void load(); }, [load]);

  if (!rows || rows.length === 0) return null;
  const canRaise = !!user?.role && RAISE_ROLES.includes(user.role);

  const raise = async () => {
    setBusy(true);
    let made = 0;
    // One at a time: each is its own invoice, and a refusal names its case.
    for (const c of rows.filter((r) => selected.has(r.id))) {
      const res = await fetch(`/api/cases/${c.id}/invoice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preview: true }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok) made += 1;
      else toast.error(`${c.case_number}: ${json?.error || "could not raise the invoice"}`);
    }
    if (made) toast.success(`${made} invoice${made === 1 ? "" : "s"} raised`);
    setBusy(false);
    await load();
    onRaised();
  };

  return (
    <Card>
      <CardContent className="py-4 space-y-2 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-medium">Awaiting invoice ({rows.length})</p>
          {canRaise && (
            <Button size="sm" disabled={busy || selected.size === 0} onClick={raise}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Raise {selected.size || ""} invoice{selected.size === 1 ? "" : "s"}
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Proformas are not emailed from here: open the case to review and send. GST Direct cases go to accounts.
        </p>
        <ul className="divide-y">
          {rows.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2 py-1">
              {canRaise && (
                <input
                  type="checkbox"
                  aria-label={`Select ${c.case_number}`}
                  disabled={!!c.blocked || busy}
                  checked={selected.has(c.id)}
                  onChange={(e) => setSelected((s) => {
                    const next = new Set(s);
                    if (e.target.checked) next.add(c.id);
                    else next.delete(c.id);
                    return next;
                  })}
                />
              )}
              <Link className="hover:underline" href={`/cases/${c.id}`}>{c.case_number} · {c.client}</Link>
              <span className="text-xs text-muted-foreground">
                {c.fee ? `${formatCurrency(c.fee)} + GST` : ""} · {INVOICE_TYPE_LABELS[c.invoiceType]}
                {c.billTo ? ` · billed to ${c.billTo === "aggregator" ? "partner" : "client"}` : ""}
              </span>
              {c.blocked && <span className="text-xs text-amber-700">{c.blocked}</span>}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
