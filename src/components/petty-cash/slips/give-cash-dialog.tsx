"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import {
  PC_SLIP_METHODS, PC_SLIP_METHOD_LABELS, addDays, isOpen, slipFigures, type PcSlipMethod,
} from "@/lib/petty-cash-slips";
import { formatCurrency } from "@/lib/utils";
import { send, type SlipsResponse } from "./shared";

const OTHER = "other";

export function GiveCashDialog({
  data, open, onOpenChange, onDone,
}: { data: SlipsResponse; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const fresh = () => ({ who: "", name: "", phone: "", amount: "", purpose: "", method: "cash" as PcSlipMethod, reference: "", due: addDays(data.today, data.dueDays) });
  const [f, setF] = useState(fresh);
  const [saving, setSaving] = useState(false);

  const amount = parseFloat(f.amount) || 0;
  const left = (data.budget?.limit ?? 0) - (data.budget?.used ?? 0);
  const over = amount > 0 && amount > left;
  const theirs = data.slips.filter((s) => f.who && s.person_id === f.who && isOpen(s)).map((s) => slipFigures(s, data.today));
  const owes = theirs.reduce((t, x) => t + x.toSend, 0);
  const late = theirs.some((x) => x.overdue);
  const needsRef = f.method !== "cash" && !over;
  const ready = !!f.who && (f.who !== OTHER || f.name.trim()) && amount > 0 && f.purpose.trim().length >= 3 && (!needsRef || f.reference.trim());

  const options = [
    ...(data.people ?? []).filter((p) => p.id !== data.viewer.id).map((p) => ({ value: p.id, label: p.full_name })),
    { value: OTHER, label: "Someone without a login…" },
  ];

  const submit = async () => {
    setSaving(true);
    try {
      const { data: slip } = await send<{ data: { status: string; slip_number: string } }>("/api/petty-cash/slips", "POST", {
        person_id: f.who === OTHER ? null : f.who,
        person_name: f.who === OTHER ? f.name.trim() : undefined,
        person_phone: f.who === OTHER ? f.phone.trim() || undefined : undefined,
        amount, purpose: f.purpose.trim(), method: f.method,
        reference: needsRef ? f.reference.trim() : undefined,
        due_date: f.due,
      });
      if (slip.status === "waiting_admin") {
        toast.warning(data.viewer.role === "admin"
          ? `${slip.slip_number} is past the limit. Approve it here or from the approvals icon before handing over the money.`
          : `${slip.slip_number} sent to admin. Do not hand over the money yet.`);
      }
      else toast.success(`${slip.slip_number} created.`);
      setF(fresh());
      onOpenChange(false);
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not create the slip");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Give petty cash</DialogTitle>
          <DialogDescription>One slip for each handover. It stays open until every rupee is accounted for.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label>Who is taking it</Label>
            <SearchableSelect value={f.who} onValueChange={(who) => setF({ ...f, who })} options={options} placeholder="Choose a person" />
          </div>
          {f.who === OTHER && (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1"><Label htmlFor="pc-name">Name</Label><Input id="pc-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
              <div className="space-y-1"><Label htmlFor="pc-phone">Phone</Label><Input id="pc-phone" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
            </div>
          )}
          {theirs.length > 0 && (owes > 0) && (
            <p className={`rounded-md px-3 py-2 text-sm ${late ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-800"}`}>
              This person has not yet sent bills for {formatCurrency(owes)}{late ? ", some of it overdue" : ""}. You can still give more.
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label htmlFor="pc-amt">Amount (₹)</Label><Input id="pc-amt" type="number" min="1" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></div>
            <div className="space-y-1"><Label htmlFor="pc-due">Send bills by</Label><Input id="pc-due" type="date" min={data.today} value={f.due} onChange={(e) => setF({ ...f, due: e.target.value })} /></div>
          </div>
          <div className="space-y-1"><Label htmlFor="pc-pur">What it is for</Label><Input id="pc-pur" value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} /></div>
          <div className="space-y-1">
            <Label>How are you giving it?</Label>
            <div className="flex flex-wrap gap-2">
              {PC_SLIP_METHODS.map((m) => (
                <Button key={m} type="button" size="sm" variant={f.method === m ? "default" : "outline"} onClick={() => setF({ ...f, method: m })}>
                  {PC_SLIP_METHOD_LABELS[m]}
                </Button>
              ))}
            </div>
          </div>
          {needsRef && (
            <div className="space-y-1">
              <Label htmlFor="pc-ref">Transaction reference</Label>
              <Input id="pc-ref" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} placeholder="Send the money first, then paste it here" />
              <p className="text-xs text-muted-foreground">The CRM only records it. You send the money in your banking app.</p>
            </div>
          )}
          <p className={`rounded-md px-3 py-2 text-sm ${over ? "bg-amber-50 text-amber-800" : "bg-muted/50 text-muted-foreground"}`}>
            {over
              ? `This passes the month's spending limit by ${formatCurrency(amount - Math.max(0, left))}, so an admin must approve it before you hand it over.`
              : `Left to give this month: ${formatCurrency(Math.max(0, left))}${amount ? ` → ${formatCurrency(left - amount)} after this` : ""}.`}
          </p>
          <Button className="w-full" disabled={!ready || saving} onClick={submit}>
            {saving ? "Saving…" : over ? "Send to admin for approval" : f.method === "cash" ? `I have given ${amount ? formatCurrency(amount) : "it"}` : `I have transferred ${amount ? formatCurrency(amount) : "it"}`}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
