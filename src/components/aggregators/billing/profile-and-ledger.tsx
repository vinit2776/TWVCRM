"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Loader2 } from "lucide-react";
import { INVOICE_TYPE_LABELS, type InvoiceType } from "@/lib/invoice-type";
import type { SoaLedger } from "@/lib/statement-of-account";
import { formatCurrency, formatDate } from "@/lib/utils";

interface Profile {
  version: number;
  pricing_mode: string;
  bill_to: string;
  payment_timing: string;
  invoice_type: InvoiceType;
  payment_due_days: number;
  effective_from: string;
}

const BILL_TO: Record<string, string> = { aggregator: "the partner", client: "the client", per_case: "chosen per case" };

/** The billing terms in force today, as set on the Billing Profile tab. */
export function BillingProfileSummary({ aggregatorId }: { aggregatorId: string }) {
  const [profile, setProfile] = useState<Profile | null | undefined>(undefined);

  useEffect(() => {
    void (async () => {
      const res = await fetch(`/api/aggregators/${aggregatorId}/billing-profile`);
      const json = await res.json().catch(() => null);
      const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
      const versions = (res.ok ? json.data : []) as Profile[];
      // Newest version already in force.
      setProfile(versions.find((v) => v.effective_from <= today) ?? null);
    })();
  }, [aggregatorId]);

  if (profile === undefined) return null;
  return (
    <p className="text-sm text-muted-foreground">
      {profile
        ? `Billing profile v${profile.version}: ${profile.payment_timing}, ${INVOICE_TYPE_LABELS[profile.invoice_type]}, billed to ${BILL_TO[profile.bill_to] ?? profile.bill_to}, due in ${profile.payment_due_days} days.`
        : "No billing profile yet. Cases follow the billing method set on this partner."}
    </p>
  );
}

/** The statement of account on screen, the same figures as the PDF. */
export function OnScreenLedger({ aggregatorId }: { aggregatorId: string }) {
  const [open, setOpen] = useState(false);
  const [ledger, setLedger] = useState<SoaLedger | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = async () => {
    const next = !open;
    setOpen(next);
    if (!next || ledger) return;
    const res = await fetch(`/api/aggregators/${aggregatorId}/statement-of-account?format=json`);
    const json = await res.json().catch(() => null);
    if (res.ok) setLedger(json.ledger);
    else setError(json?.error || "Could not load the statement");
  };

  return (
    <Card>
      <CardContent className="py-4 space-y-2 text-sm">
        <div className="flex items-center justify-between">
          <p className="font-medium">Statement{ledger ? ` · ${ledger.range.label}` : ""}</p>
          <Button size="sm" variant="ghost" onClick={toggle} aria-expanded={open}>{open ? "Hide" : "Show"}</Button>
        </div>
        {open && (error ? <p className="text-muted-foreground">{error}</p> : !ledger ? <Loader2 className="h-4 w-4 animate-spin" /> : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="text-left text-xs text-muted-foreground">
                <tr><th className="py-1">Date</th><th>Document</th><th>Particulars</th><th className="text-right">Billed</th><th className="text-right">Received</th><th className="text-right">Balance</th></tr>
              </thead>
              <tbody>
                <tr className="border-t"><td colSpan={5} className="py-1">Opening balance</td><td className="text-right tabular-nums">{formatCurrency(ledger.opening)}</td></tr>
                {ledger.rows.map((r, i) => (
                  <tr key={i} className="border-t align-top">
                    <td className="py-1 whitespace-nowrap">{formatDate(r.date)}</td>
                    <td className="font-mono text-xs">{r.document}</td>
                    <td>{r.particulars}</td>
                    <td className="text-right tabular-nums">{r.debit ? formatCurrency(r.debit) : ""}</td>
                    <td className="text-right tabular-nums">{r.credit ? formatCurrency(r.credit) : ""}</td>
                    <td className="text-right tabular-nums">{formatCurrency(r.balance)}</td>
                  </tr>
                ))}
                <tr className="border-t font-medium"><td colSpan={3} className="py-1">Closing</td><td className="text-right tabular-nums">{formatCurrency(ledger.totalDebit)}</td><td className="text-right tabular-nums">{formatCurrency(ledger.totalCredit)}</td><td className="text-right tabular-nums">{formatCurrency(ledger.closing)}</td></tr>
              </tbody>
            </table>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
