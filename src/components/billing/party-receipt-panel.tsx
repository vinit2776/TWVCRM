"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { IndianRupee, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { STATEMENT_PAYMENT_MODES, TDS_SECTIONS, TDS_SECTION_LABELS } from "@/lib/constants";
import { allocateOldestFirst, balancePaise, validateAllocations } from "@/lib/vo-receipt-allocation";
import type { OpenInvoice, ReceiptParty } from "@/lib/vo-receipt-server";
import { formatCurrency, formatDate } from "@/lib/utils";

type Line = { cash: string; tds: string; section: string };
const blank: Line = { cash: "", tds: "", section: TDS_SECTIONS[0] };
const num = (v: string) => (v.trim() === "" ? 0 : Number(v));

/** Record one payment and split it across the party's open invoices. */
export function PartyReceiptPanel({ party, partyName, onRecorded }: { party: ReceiptParty; partyName: string; onRecorded: () => void }) {
  const [open, setOpen] = useState(false);
  const [invoices, setInvoices] = useState<OpenInvoice[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const [mode, setMode] = useState<string>(STATEMENT_PAYMENT_MODES[0].value);
  const [reference, setReference] = useState("");
  const [lines, setLines] = useState<Record<string, Line>>({});
  const [key, setKey] = useState("");

  const show = async () => {
    setOpen(true);
    setLoading(true);
    setAmount("");
    setReference("");
    setLines({});
    setDate(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }));
    setKey(crypto.randomUUID());
    const query = new URLSearchParams(party as Record<string, string>).toString();
    const res = await fetch(`/api/billing-receipts?${query}`);
    const json = await res.json().catch(() => null);
    if (res.ok) setInvoices(json.data);
    else toast.error(json?.error || "Could not load the open invoices");
    setLoading(false);
  };

  const line = (id: string) => lines[id] ?? blank;
  const setLine = (id: string, patch: Partial<Line>) => setLines((l) => ({ ...l, [id]: { ...line(id), ...patch } }));

  // Cash goes to the oldest due first, leaving room for any TDS already typed.
  const spread = (value: string, current: Record<string, Line> = lines) => {
    const tds = Object.fromEntries(
      invoices.map((i) => [i.id, { amount: num((current[i.id] ?? blank).tds), section: (current[i.id] ?? blank).section }]),
    );
    const { allocations } = allocateOldestFirst(invoices, num(value), tds);
    setLines(Object.fromEntries(invoices.map((i) => {
      const a = allocations.find((x) => x.statement_id === i.id);
      return [i.id, { ...(current[i.id] ?? blank), cash: a ? String(a.amount) : "" }];
    })));
  };

  const allocations = invoices
    .filter((i) => num(line(i.id).cash) > 0 || num(line(i.id).tds) > 0)
    .map((i) => ({
      statement_id: i.id,
      amount: num(line(i.id).cash),
      tds_amount: num(line(i.id).tds),
      tds_section: num(line(i.id).tds) > 0 ? line(i.id).section : null,
    }));
  const problems = num(amount) > 0 ? validateAllocations(invoices, allocations, num(amount)) : [];
  const allocated = allocations.reduce((s, a) => s + a.amount, 0);

  const save = async () => {
    setSaving(true);
    const res = await fetch("/api/billing-receipts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...party, amount: num(amount), payment_date: date, payment_mode: mode,
        reference: reference || undefined, idempotency_key: key, allocations,
      }),
    });
    const json = await res.json().catch(() => null);
    setSaving(false);
    if (!res.ok) return toast.error(json?.error || "Could not record the receipt");
    toast.success(`Receipt of ${formatCurrency(num(amount))} recorded`);
    for (const w of json?.warnings ?? []) toast.warning(w);
    setOpen(false);
    onRecorded();
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={show}>
        <IndianRupee className="mr-2 h-4 w-4" />
        Record payment
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Record a payment from {partyName}</DialogTitle>
            <DialogDescription>One amount received, split across open invoices. The oldest are filled first.</DialogDescription>
          </DialogHeader>

          <div className="grid gap-3 sm:grid-cols-4">
            <div className="space-y-1">
              <Label htmlFor="receipt-amount">Amount received</Label>
              <Input id="receipt-amount" type="number" min="0" step="0.01" value={amount}
                onChange={(e) => { setAmount(e.target.value); spread(e.target.value); }} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="receipt-date">Date</Label>
              <Input id="receipt-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>Mode</Label>
              <Select value={mode} onValueChange={setMode}>
                <SelectTrigger aria-label="Payment mode"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {STATEMENT_PAYMENT_MODES.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="receipt-ref">Reference (UTR, cheque)</Label>
              <Input id="receipt-ref" value={reference} maxLength={120} onChange={(e) => setReference(e.target.value)} />
            </div>
          </div>

          {loading ? (
            <div className="py-6 text-center"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></div>
          ) : invoices.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No open invoices.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr><th className="py-1">Invoice</th><th>Due</th><th className="text-right">Balance</th><th className="pl-3">Cash</th><th>TDS</th><th>Section</th></tr>
                </thead>
                <tbody>
                  {invoices.map((i) => (
                    <tr key={i.id} className="border-t">
                      <td className="py-1">
                        <div className="font-mono text-xs">{i.statement_number}</div>
                        {i.client_name && <div className="text-xs text-muted-foreground">{i.client_name}</div>}
                      </td>
                      <td className="text-xs">{i.due_date ? formatDate(i.due_date) : "Not sent"}</td>
                      <td className="text-right tabular-nums">{formatCurrency(balancePaise(i) / 100)}</td>
                      <td className="pl-3"><Input className="h-8 w-28" type="number" min="0" step="0.01" aria-label={`Cash for ${i.statement_number}`}
                        value={line(i.id).cash} onChange={(e) => setLine(i.id, { cash: e.target.value })} /></td>
                      <td><Input className="h-8 w-24" type="number" min="0" step="0.01" aria-label={`TDS for ${i.statement_number}`}
                        value={line(i.id).tds} onChange={(e) => setLine(i.id, { tds: e.target.value })} /></td>
                      <td>
                        <select className="h-8 rounded border bg-background px-1 text-xs" aria-label={`TDS section for ${i.statement_number}`}
                          value={line(i.id).section} onChange={(e) => setLine(i.id, { section: e.target.value })}>
                          {TDS_SECTIONS.map((s) => <option key={s} value={s}>{TDS_SECTION_LABELS[s] ?? s}</option>)}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {invoices.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>Allocated {formatCurrency(allocated)} of {formatCurrency(num(amount))}</span>
              <Button size="sm" variant="ghost" onClick={() => spread(amount)}>Reset to oldest first</Button>
            </div>
          )}
          {problems.length > 0 && <p className="text-xs text-red-600">{problems.join(". ")}</p>}

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={save} disabled={saving || !date || num(amount) <= 0 || allocations.length === 0 || problems.length > 0}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Record receipt
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
