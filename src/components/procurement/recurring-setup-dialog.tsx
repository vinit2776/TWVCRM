"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { EMPTY_PREAPPROVAL, PreapproveAccountFields, preapprovalPayload, preapprovalProblem, type PreapprovalValue } from "@/components/procurement/account-preapproval";
import { requestInvoiceExtraction } from "@/lib/procurement/invoice-extract-client";
import type { VendorBill } from "@/types";

/**
 * Makes an approved bill the start of a recurring pre-approval, or changes the setup it already has.
 * Admin only; saving counts as the approval, so later bills within the limits go to Accounts.
 */
export function RecurringSetupDialog({
  bill,
  open,
  onOpenChange,
  onSaved,
}: {
  bill: VendorBill;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const rule = bill.account_rule;
  const [number, setNumber] = useState(bill.billing_account?.account_number ?? "");
  const [label, setLabel] = useState(bill.billing_account?.label ?? "");
  const [limits, setLimits] = useState<PreapprovalValue>(
    rule
      ? {
          ...EMPTY_PREAPPROVAL,
          enabled: true,
          expected: String(rule.expected_amount),
          tolerance: String(rule.tolerance_percent),
          cap: String(rule.max_auto_approve_amount),
          cycle: (["monthly", "quarterly", "yearly"].includes(rule.billing_cycle) ? rule.billing_cycle : "monthly") as PreapprovalValue["cycle"],
          department: (rule.department as PreapprovalValue["department"]) ?? "administration",
        }
      : { ...EMPTY_PREAPPROVAL, enabled: true },
  );
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [busy, setBusy] = useState<"read" | "save" | "stop" | null>(null);
  const total = Number(bill.total_amount);

  const readInvoice = async () => {
    if (!bill.invoice_file_url) return;
    setBusy("read");
    try {
      const blob = await (await fetch(bill.invoice_file_url)).blob();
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

  const call = async (method: "POST" | "DELETE", body?: unknown) => {
    const res = await fetch(`/api/procurement/bills/${bill.id}/recurring`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(typeof json.error === "string" ? json.error : "Could not save");
      return false;
    }
    return true;
  };

  const save = async () => {
    const problem = preapprovalProblem(limits, total);
    if (!number.trim() || !label.trim()) return toast.error("Enter the account number printed on the bill and a label");
    if (problem) return toast.error(problem);
    setBusy("save");
    const ok = await call("POST", { account_number: number.trim(), label: label.trim(), ...preapprovalPayload(limits, total) });
    setBusy(null);
    if (ok) {
      toast.success("Saved. Later bills for this account within the limits go straight to Accounts.");
      onOpenChange(false);
      onSaved();
    }
  };

  const stop = async () => {
    setBusy("stop");
    const ok = await call("DELETE");
    setBusy(null);
    if (ok) {
      toast.success("Pre-approval stopped. Later bills will need approval again.");
      onOpenChange(false);
      onSaved();
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{rule ? "Edit recurring setup" : "Make this a recurring bill"}</DialogTitle>
          <DialogDescription>
            Later bills for this account within the limits skip approval and go straight to Accounts. Anything outside them still comes to you.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="rec-number">Account number on the bill</Label>
              <Input id="rec-number" value={number} maxLength={60} onChange={(e) => setNumber(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rec-label">Label</Label>
              <Input id="rec-label" value={label} maxLength={80} placeholder="Front desk internet" onChange={(e) => setLabel(e.target.value)} />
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
          {bill.invoice_file_url && (
            <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={readInvoice}>
              {busy === "read" && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Read number from invoice
            </Button>
          )}
          <PreapproveAccountFields bill={bill} value={limits} onChange={setLimits} alwaysOn />
        </div>
        <DialogFooter className="gap-2">
          {rule && <Button variant="outline" disabled={!!busy} onClick={stop}>Stop pre-approval</Button>}
          <Button disabled={!!busy} onClick={save}>
            {busy === "save" && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
            {rule ? "Save changes" : "Make recurring"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
