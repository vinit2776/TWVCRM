"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatCurrency } from "@/lib/utils";
import type { LeadOption } from "@/components/contracts/exit/release-split";

const leadLabel = (l: LeadOption) => {
  const person = `${l.first_name ?? ""} ${l.last_name ?? ""}`.trim();
  return l.company ? `${l.company}${person ? ` (${person})` : ""}` : person || "Customer";
};

/** Ask to move free deposit to another customer. A different admin approves. */
export function MoveDepositDialog({ leadId, free, open, onOpenChange, onDone }: {
  leadId: string;
  /** Deposit not needed by any of this customer's contracts. */
  free: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState<LeadOption | null>(null);
  const [search, setSearch] = useState("");
  const [options, setOptions] = useState<LeadOption[]>([]);
  const [reason, setReason] = useState("");
  const [proof, setProof] = useState<File | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (open) { setAmount(String(free)); setTo(null); setSearch(""); setReason(""); setProof(null); }
  }, [open, free]);

  useEffect(() => {
    if (to || search.trim().length < 2) { setOptions([]); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/leads?search=${encodeURIComponent(search.trim())}&limit=8`, { signal: controller.signal })
        .then((r) => r.json())
        .then((j) => setOptions(((j.data ?? []) as LeadOption[]).filter((l) => l.id !== leadId)))
        .catch(() => {});
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [search, to, leadId]);

  const value = Number(amount);
  const problem = !(value > 0) ? "Enter an amount."
    : value > free + 0.005 ? `At most ${formatCurrency(free)} is free to move.`
    : !to ? "Choose the customer receiving the deposit."
    : reason.trim().length < 3 ? "Give a reason."
    : null;

  const send = async () => {
    if (!to || problem) return;
    setSending(true);
    const form = new FormData();
    form.set("from_lead_id", leadId);
    form.set("to_lead_id", to.id);
    form.set("amount", String(value));
    form.set("reason", reason.trim());
    if (proof) form.set("proof", proof);
    const res = await fetch("/api/deposit-transfers", { method: "POST", body: form });
    setSending(false);
    if (res.ok) { toast.success("Sent for approval by another admin"); onOpenChange(false); onDone(); }
    else { const err = await res.json().catch(() => null); toast.error(err?.error || "Couldn't send the request"); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Move deposit to another customer</DialogTitle>
          <DialogDescription>
            {formatCurrency(free)} is free: none of this customer&apos;s contracts need it. The amount is held back now. A different admin has to approve before it reaches the other customer.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <div className="space-y-1">
            <Label htmlFor="mv-amount" className="text-xs">Amount</Label>
            <Input id="mv-amount" type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="mv-to" className="text-xs">Receiving customer (must already have a contract)</Label>
            {to ? (
              <div className="flex items-center justify-between gap-2 rounded-md border bg-white px-3 py-1.5">
                <span>{leadLabel(to)}</span>
                <Button type="button" variant="ghost" size="sm" className="h-6 text-xs" onClick={() => { setTo(null); setSearch(""); }}>Change</Button>
              </div>
            ) : (
              <>
                <Input id="mv-to" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by company or name" />
                {options.length > 0 && (
                  <div className="divide-y rounded-md border bg-white">
                    {options.map((l) => (
                      <button key={l.id} type="button" className="block w-full px-3 py-1.5 text-left hover:bg-muted" onClick={() => setTo(l)}>{leadLabel(l)}</button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor="mv-reason" className="text-xs">Reason</Label>
            <Input id="mv-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="mv-proof" className="text-xs">Customer&apos;s letter or email (optional)</Label>
            <Input id="mv-proof" type="file" accept="image/*,application/pdf" onChange={(e) => setProof(e.target.files?.[0] ?? null)} />
          </div>
          {problem && <p className="text-xs text-amber-700">{problem}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          <Button disabled={!!problem || sending} onClick={send}>
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Send for approval"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
