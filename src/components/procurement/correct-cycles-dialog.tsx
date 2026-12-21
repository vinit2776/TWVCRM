"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BILLING_CYCLE_LABELS, SERVICE_PO_BILLING_CYCLES, type ServicePoBillingCycle } from "@/lib/constants";
import { CYCLE_UNIT_LABEL } from "@/lib/procurement/amc-billing";
import { correctionBlocker, planCorrection, spreadVisits } from "@/lib/procurement/amc-correct-cycles";
import { formatCurrency, formatDate } from "@/lib/utils";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  po: {
    id: string;
    po_number: string;
    status: string;
    billing_cycle: ServicePoBillingCycle;
    opening_cycles?: number | null;
    amc_start_date?: string | null;
    amc_end_date?: string | null;
    service_start_date?: string | null;
    amc_terminated_at?: string | null;
    total_ordered_amount: number;
    amc_visits_covered?: number | null;
    amc_visits_used?: number | null;
  };
  /** Service reports and invoices already filed; either one ties the contract's cycles down. */
  reportCount: number;
  billCount: number;
  onSaved: () => void | Promise<void>;
}

/**
 * Corrects an AMC's payment cycle and visits when nothing has been reported against it yet.
 * The contract total is kept; the preview shows the new cycles before anything is saved.
 */
export function CorrectCyclesDialog({ open, onOpenChange, po, reportCount, billCount, onSaved }: Props) {
  const [cycle, setCycle] = useState<ServicePoBillingCycle>(po.billing_cycle);
  const [visits, setVisits] = useState("");
  const [unlimited, setUnlimited] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCycle(po.billing_cycle);
    setUnlimited(po.amc_visits_covered == null);
    setVisits(po.amc_visits_covered != null ? String(po.amc_visits_covered) : "");
    setReason("");
  }, [open, po.billing_cycle, po.amc_visits_covered]);

  const visitsNum = unlimited ? null : parseInt(visits, 10);
  const visitsValid = unlimited || (Number.isInteger(visitsNum) && (visitsNum as number) > 0);
  const blocker = correctionBlocker({
    terminated: !!po.amc_terminated_at,
    poStatus: po.status,
    openingCycles: Number(po.opening_cycles ?? 0),
    serviceReports: reportCount,
    bills: billCount,
    // Visit reports are not loaded here; the server checks them and says so.
    visitReports: 0,
    visitsUsed: Number(po.amc_visits_used ?? 0),
    newVisits: visitsValid ? (visitsNum as number | null) : null,
  });
  const plan = useMemo(
    () => planCorrection({ start: po.amc_start_date ?? po.service_start_date, end: po.amc_end_date, cycle, total: Number(po.total_ordered_amount) }),
    [po.amc_start_date, po.service_start_date, po.amc_end_date, po.total_ordered_amount, cycle]
  );
  const spread = plan.ok && visitsNum != null && visitsValid ? spreadVisits(visitsNum, cycle, plan.count) : null;
  const unit = CYCLE_UNIT_LABEL[cycle];
  const Unit = unit.charAt(0).toUpperCase() + unit.slice(1);
  const unchanged = cycle === po.billing_cycle && (unlimited ? po.amc_visits_covered == null : visitsNum === po.amc_visits_covered);
  const canSave = !blocker && plan.ok && visitsValid && reason.trim().length >= 5 && !unchanged && !saving;

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/procurement/amc/${po.id}/correct-cycles`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ billing_cycle: cycle, amc_visits_covered: unlimited ? null : visitsNum, reason: reason.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(typeof json.error === "string" ? json.error : "Could not save the correction");
        return;
      }
      toast.success(
        `Saved. This contract is now billed ${BILLING_CYCLE_LABELS[cycle].toLowerCase()}: ${json.data.cycle_count} ${unit}${json.data.cycle_count > 1 ? "s" : ""} of ${formatCurrency(json.data.unit_cost_per_cycle)}.`
      );
      onOpenChange(false);
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!saving) onOpenChange(o); }}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Correct payment cycle and visits — {po.po_number}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <p className="text-sm text-muted-foreground">
            Payment cycle is how often the vendor bills. Service visits is how often the vendor comes. They are set separately.
          </p>
          {blocker ? (
            <p className="text-sm rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900">{blocker}</p>
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Payment cycle</Label>
                  <select value={cycle} onChange={(e) => setCycle(e.target.value as ServicePoBillingCycle)} className="w-full h-9 px-2 rounded-md border bg-background text-sm">
                    {SERVICE_PO_BILLING_CYCLES.map((c) => <option key={c} value={c}>{BILLING_CYCLE_LABELS[c]}</option>)}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label>Service visits in the contract</Label>
                  <Input type="number" min={1} disabled={unlimited} value={unlimited ? "" : visits} onChange={(e) => setVisits(e.target.value)} />
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
                    <input type="checkbox" checked={unlimited} onChange={(e) => setUnlimited(e.target.checked)} className="rounded" /> Unlimited
                  </label>
                  {(po.amc_visits_used ?? 0) > 0 && <p className="text-xs text-muted-foreground">{po.amc_visits_used} already used.</p>}
                </div>
              </div>

              <div className="rounded-lg border-2 border-blue-200 bg-blue-50/60 px-4 py-3 text-sm text-blue-900">
                <p className="font-medium">No cycle has a report yet, so the whole contract is re-split.</p>
                <p className="text-xs text-blue-800/80">
                  The contract total of {formatCurrency(Number(po.total_ordered_amount))} is kept. The cost per cycle is recalculated and the PO line follows.
                </p>
              </div>

              {plan.ok ? (
                <div>
                  <p className="text-sm font-medium mb-2">How the contract looks after the change</p>
                  <div className="rounded-md border overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b bg-muted/50">
                          <th className="px-3 py-2 text-left font-medium">{Unit}</th>
                          <th className="px-3 py-2 text-left font-medium">Dates</th>
                          <th className="px-3 py-2 text-left font-medium">Amount before GST</th>
                          {spread && <th className="px-3 py-2 text-left font-medium">Visits</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {plan.rows.map((r, i) => (
                          <tr key={r.n} className="border-b last:border-0">
                            <td className="px-3 py-2 font-medium">{r.n}</td>
                            <td className="px-3 py-2">{formatDate(r.from)} – {formatDate(r.to)}</td>
                            <td className="px-3 py-2">{formatCurrency(r.amount)}</td>
                            {spread && <td className="px-3 py-2">{spread[i]}</td>}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {spread && spread.some((n) => n === 0) && (
                    <p className="text-xs text-muted-foreground mt-2">
                      Some {unit}s have no visit in them. Those still need one report to be paid, as before.
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-sm rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-800">{plan.error}</p>
              )}

              {!visitsValid && <p className="text-xs text-red-700">Enter the number of visits, or tick Unlimited.</p>}
              <div className="space-y-1.5">
                <Label>Why is this being corrected? <span className="text-red-500">*</span></Label>
                <Input placeholder="For example: vendor invoices half-yearly, entered as yearly by mistake" value={reason} onChange={(e) => setReason(e.target.value)} />
                <p className="text-xs text-muted-foreground">Kept in the contract&apos;s activity and the audit log: who, when, before and after, and this reason.</p>
              </div>
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>{blocker ? "Close" : "Cancel"}</Button>
          {!blocker && (
            <Button disabled={!canSave} onClick={save}>
              {saving && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Apply correction
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
