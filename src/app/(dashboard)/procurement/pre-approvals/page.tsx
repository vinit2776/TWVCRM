"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useRecurringAccounts } from "@/components/procurement/recurring-bill-shortcuts";
import { AttachToAccount, type AttachTarget } from "@/components/procurement/attach-to-account";
import { requestInvoiceExtraction } from "@/lib/procurement/invoice-extract-client";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { RecurringBillRule } from "@/types";

interface UsedBill {
  id: string;
  bill_number: string;
  invoice_date: string;
  total_amount: number;
  auto_approved: boolean;
  payment_status: string;
  invoice_file_url: string | null;
}

type UnmappedRule = RecurringBillRule & { bills: UsedBill[] };

function MapRuleCard({ rule, onDone }: { rule: UnmappedRule; onDone: () => void }) {
  const [number, setNumber] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState<"read" | "save" | "stop" | null>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const invoice = rule.bills.find((b) => b.invoice_file_url);

  const readInvoice = async () => {
    setBusy("read");
    try {
      const blob = await (await fetch(invoice!.invoice_file_url!)).blob();
      const read = await requestInvoiceExtraction(new File([blob], "invoice", { type: blob.type }));
      const found = read?.accountNumbers ?? [];
      setSuggestions(found);
      if (found.length === 0) toast.info("No account number could be read. Open the invoice and type it.");
    } catch {
      toast.info("The invoice could not be read. Open it and type the number.");
    } finally {
      setBusy(null);
    }
  };

  const send = async (kind: "save" | "stop") => {
    setBusy(kind);
    const res =
      kind === "save"
        ? await fetch(`/api/procurement/pre-approvals/${rule.id}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ account_number: number.trim(), label: label.trim() }),
          })
        : await fetch(`/api/procurement/vendors/${rule.vendor_id}/recurring-bill-rules/${rule.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "pause" }),
          });
    const json = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) {
      toast.error(typeof json.error === "string" ? json.error : "Could not save");
      return;
    }
    toast.success(kind === "save" ? "Account mapped. Its pre-approval applies again." : "Pre-approval stopped");
    onDone();
  };

  return (
    <Card>
      <CardContent className="py-4 space-y-3">
        <div>
          <p className="font-medium">{rule.procurement_vendors?.name}</p>
          <p className="text-sm text-muted-foreground">
            {formatCurrency(rule.expected_amount)} ±{rule.tolerance_percent}%, never above{" "}
            {formatCurrency(rule.max_auto_approve_amount)}
          </p>
        </div>
        <ul className="text-sm space-y-1">
          {rule.bills.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-x-3">
              <Link href={`/procurement/bills/${b.id}`} className="font-mono underline">{b.bill_number}</Link>
              <span>{formatDate(b.invoice_date)}</span>
              <span>{formatCurrency(b.total_amount)}</span>
              <span className="text-muted-foreground">{b.auto_approved ? "auto-approved" : "approved by a person"}</span>
              {b.invoice_file_url && (
                <a href={b.invoice_file_url} target="_blank" rel="noopener noreferrer" className="text-blue-700 underline">
                  Open invoice
                </a>
              )}
            </li>
          ))}
        </ul>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor={`number-${rule.id}`}>Which account number is this pre-approval for?</Label>
            <Input id={`number-${rule.id}`} value={number} maxLength={60} onChange={(e) => setNumber(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`label-${rule.id}`}>Label</Label>
            <Input id={`label-${rule.id}`} value={label} maxLength={80} placeholder="Front desk internet" onChange={(e) => setLabel(e.target.value)} />
          </div>
        </div>
        {suggestions.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">Read from the invoice:</span>
            {suggestions.map((s) => (
              <Button key={s} type="button" size="sm" variant="outline" onClick={() => setNumber(s)}>{s}</Button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {invoice && (
            <Button variant="outline" size="sm" disabled={!!busy} onClick={readInvoice}>
              {busy === "read" && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Read number from invoice
            </Button>
          )}
          <Button variant="outline" size="sm" disabled={!!busy} onClick={() => send("stop")}>Stop pre-approval</Button>
          <Button size="sm" disabled={!!busy || !number.trim() || !label.trim()} onClick={() => send("save")}>
            Map account
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

const CYCLE_LABELS: Record<string, string> = { monthly: "monthly", quarterly: "quarterly", half_yearly: "half-yearly", yearly: "yearly" };

/** What is already set up: each account that skips approval, with the limits it has to stay within. */
function ActiveAccounts() {
  const rows = useRecurringAccounts();
  if (!rows) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  return (
    <div className="space-y-2">
      <div>
        <h2 className="text-lg font-semibold">Set up and running</h2>
        <p className="text-sm text-muted-foreground">
          A bill for one of these accounts skips approval and goes straight to Accounts when the invoice shows the account number
          and the amount is within the limits. Anything else waits for an admin.
        </p>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing is set up yet. Start from a bill below, or open an approved bill and choose Make this a recurring bill.</p>
      ) : (
        <Card>
          <CardContent className="py-1 divide-y">
            {rows.map((r) => (
              <div key={r.account_id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{r.vendor_name.trim()} · {r.account_label}</p>
                  <p className="text-sm text-muted-foreground">
                    Account {r.account_number}
                    {r.expected_amount != null
                      ? ` · usually ${formatCurrency(r.expected_amount)} ±${r.tolerance_percent}%, never above ${formatCurrency(r.max_auto_approve_amount ?? 0)}`
                      : ""}
                    {` · ${CYCLE_LABELS[r.billing_cycle] ?? r.billing_cycle}`}
                  </p>
                </div>
                {r.anchor_bill_id && (
                  <Button asChild size="sm" variant="outline">
                    <Link href={`/procurement/bills/${r.anchor_bill_id}?recurring=1`}>Edit or stop</Link>
                  </Button>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

interface Candidate {
  vendor_id: string;
  vendor_name: string;
  account_id: string | null;
  account_label: string | null;
  account_number: string | null;
  months: number;
  typical_amount: number;
  latest_bill_id: string;
  latest_invoice_date: string;
  bill_ids: string[];
  vendor_accounts: AttachTarget[];
}

interface Dismissed {
  id: string;
  vendor_name: string;
  account_label: string | null;
}

/** Bills that repeat but have no pre-approval, so the admin can set each one up without hunting through invoices. */
function LooksRecurring() {
  const [rows, setRows] = useState<Candidate[] | null>(null);
  const [dismissed, setDismissed] = useState<Dismissed[]>([]);
  const [showHidden, setShowHidden] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    fetch("/api/procurement/pre-approvals/candidates")
      .then((r) => (r.ok ? r.json() : { data: [] }))
      .then((j) => {
        setRows(j.data ?? []);
        setDismissed(j.dismissed ?? []);
      })
      .catch(() => setRows([]));
  }, []);
  useEffect(() => { load(); }, [load]);

  const change = async (busyKey: string, method: "POST" | "DELETE", body: object, done: string) => {
    setBusy(busyKey);
    const res = await fetch("/api/procurement/pre-approvals/dismiss", {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) {
      toast.error(typeof json.error === "string" ? json.error : "Could not save");
      return;
    }
    toast.success(done);
    load();
  };

  if (!rows || (rows.length === 0 && dismissed.length === 0)) return null;
  return (
    <div className="space-y-2">
      <div>
        <h2 className="text-lg font-semibold">Looks recurring</h2>
        <p className="text-sm text-muted-foreground">
          The same vendor billed a similar amount in several months and has no pre-approval. Open one to confirm and set it up. If one is not recurring, choose Not recurring and it will not be suggested again. Nothing is approved automatically unless you set it up.
        </p>
      </div>
      {rows.map((c) => (
        <Card key={`${c.vendor_id}-${c.account_id ?? "none"}`}>
          <CardContent className="py-3 flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{c.vendor_name}{c.account_label ? ` · ${c.account_label}` : ""}</p>
              <p className="text-sm text-muted-foreground">
                {c.months} months, about {formatCurrency(c.typical_amount)}, last {formatDate(c.latest_invoice_date)}
                {c.account_number ? ` · ${c.account_number}` : " · no account number on these bills"}
              </p>
            </div>
            <Button asChild size="sm" variant="outline">
              <Link href={`/procurement/bills/${c.latest_bill_id}?recurring=1`}>Review and set up</Link>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy !== null}
              onClick={() =>
                change(
                  `${c.vendor_id}-${c.account_id ?? "none"}`,
                  "POST",
                  { vendor_id: c.vendor_id, account_id: c.account_id },
                  "Hidden. You can show it again below.",
                )
              }
            >
              {busy === `${c.vendor_id}-${c.account_id ?? "none"}` && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Not recurring
            </Button>
            {c.vendor_accounts.length > 0 && (
              <div className="w-full space-y-1">
                <p className="text-xs text-muted-foreground">
                  This vendor already has a pre-approved account. If these are its older bills, attach them to it instead.
                </p>
                <AttachToAccount
                  billIds={c.bill_ids}
                  accounts={c.vendor_accounts}
                  onDone={load}
                  buttonLabel={`Attach ${c.bill_ids.length} bills`}
                />
              </div>
            )}
          </CardContent>
        </Card>
      ))}
      {rows.length === 0 && <p className="text-sm text-muted-foreground">Nothing else looks recurring.</p>}
      {dismissed.length > 0 && (
        <div className="space-y-2">
          <Button size="sm" variant="link" className="px-0" aria-expanded={showHidden} onClick={() => setShowHidden((v) => !v)}>
            {showHidden ? "Hide" : "Show"} marked as not recurring ({dismissed.length})
          </Button>
          {showHidden && (
            <Card>
              <CardContent className="py-1 divide-y">
                {dismissed.map((d) => (
                  <div key={d.id} className="flex flex-wrap items-center gap-3 py-2">
                    <p className="min-w-0 flex-1 text-sm">{d.vendor_name}{d.account_label ? ` · ${d.account_label}` : ""}</p>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy !== null}
                      onClick={() => change(d.id, "DELETE", { id: d.id }, "It can be suggested again.")}
                    >
                      Show again
                    </Button>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

export default function PreApprovalMappingPage() {
  const [rules, setRules] = useState<UnmappedRule[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/procurement/pre-approvals");
    const json = await res.json().catch(() => ({}));
    if (!res.ok) setError(typeof json.error === "string" ? json.error : "Could not load pre-approvals");
    else setRules(json.data ?? []);
  }, []);

  useEffect(() => { load(); }, [load]);

  return (
    <div className="space-y-4 max-w-3xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold">Recurring bills</h1>
        <p className="text-sm text-muted-foreground">
          Phone, internet and similar bills that repeat. Set an account up once and its next bills do not need approval.
        </p>
      </div>
      {error ? (
        <p className="text-sm text-red-600">{error}</p>
      ) : rules === null ? (
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      ) : (
        <>
          <ActiveAccounts />
          {rules.length > 0 && (
            <div className="space-y-2">
              <div>
                <h2 className="text-lg font-semibold">Needs an account number</h2>
                <p className="text-sm text-muted-foreground">
                  These pre-approvals were set for a whole vendor. They approve nothing until you say which account number each one is for.
                </p>
              </div>
              {rules.map((rule) => <MapRuleCard key={rule.id} rule={rule} onDone={load} />)}
            </div>
          )}
        </>
      )}
      <LooksRecurring />
    </div>
  );
}
