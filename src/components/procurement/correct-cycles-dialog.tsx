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
import { correctionBlocker, firstFittingKeep, keepChoices, planAnyCorrection, spreadVisitsOver, touchedCycles } from "@/lib/procurement/amc-correct-cycles";
import { isSplit, poSchedule } from "@/lib/procurement/amc-schedule";
import { formatCurrency, formatDate } from "@/lib/utils";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  po: {
    id: string;
    po_number: string;
    status: string;
    billing_cycle: ServicePoBillingCycle;
    unit_cost_per_cycle?: number | null;
    cycle_split_after?: number | null;
    previous_billing_cycle?: string | null;
    previous_unit_cost_per_cycle?: number | null;
    opening_cycles?: number | null;
    amc_start_date?: string | null;
    amc_end_date?: string | null;
    service_start_date?: string | null;
    amc_terminated_at?: string | null;
    total_ordered_amount: number;
    amc_visits_covered?: number | null;
    amc_visits_used?: number | null;
  };
  /** The cycle number of every service report filed; each ties its cycle down. */
  reportCycles: number[];
  /** Invoices on the contract that are not withdrawn. */
  billCount: number;
  onSaved: () => void | Promise<void>;
}

/**
 * Corrects an AMC's payment cycle and visits. Cycles that already have a report, a visit report, an
 * invoice or an opening entry stay as they are; the rest is re-split from a chosen start point. The
 * contract total is kept, and the preview shows the new cycles before anything is saved.
 */
export function CorrectCyclesDialog({ open, onOpenChange, po, reportCycles, billCount, onSaved }: Props) {
  const [cycle, setCycle] = useState<ServicePoBillingCycle>(po.billing_cycle);
  const [keep, setKeep] = useState<number | null>(null);
  const [visits, setVisits] = useState("");
  const [unlimited, setUnlimited] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const opening = Number(po.opening_cycles ?? 0);
  const touched = touchedCycles(opening, reportCycles);
  const choices = useMemo(() => keepChoices(po, touched), [po, touched]);
  const schedule = useMemo(() => poSchedule(po), [po]);

  useEffect(() => {
    if (!open) return;
    setCycle(po.billing_cycle);
    setKeep(choices.length ? (isSplit(po) ? (po.cycle_split_after as number) : choices[0]) : null);
    setUnlimited(po.amc_visits_covered == null);
    setVisits(po.amc_visits_covered != null ? String(po.amc_visits_covered) : "");
    setReason("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const changeCycle = (c: ServicePoBillingCycle) => {
    setCycle(c);
    if (choices.length) {
      // Move the start to the first point where this cycle lines up; keep the current one if it already does.
      const fits = keep != null ? firstFittingKeep(po, touched, c, keep) : null;
      setKeep(fits ?? firstFittingKeep(po, touched, c) ?? keep);
    }
  };

  const visitsNum = unlimited ? null : parseInt(visits, 10);
  const visitsValid = unlimited || (Number.isInteger(visitsNum) && (visitsNum as number) > 0);
  const blocker = correctionBlocker({
    terminated: !!po.amc_terminated_at,
    poStatus: po.status,
    touched,
    totalCycles: schedule.length,
    splitAfter: isSplit(po) ? Number(po.cycle_split_after) : null,
    bills: billCount,
    visitsUsed: Number(po.amc_visits_used ?? 0),
    newVisits: visitsValid ? (visitsNum as number | null) : null,
  });
  const result = useMemo(
    () => planAnyCorrection(po, { cycle, touched, keep: choices.length ? keep : null }),
    [po, cycle, touched, keep, choices.length]
  );
  const plan = result.ok ? result.plan : null;
  const spread = plan && visitsNum != null && visitsValid ? spreadVisitsOver(visitsNum, plan.rows) : null;
  const cycleFits = (c: ServicePoBillingCycle) =>
    choices.length ? firstFittingKeep(po, touched, c) != null : planAnyCorrection(po, { cycle: c, touched, keep: null }).ok;
  const unitOf = (c: ServicePoBillingCycle) => {
    const u = CYCLE_UNIT_LABEL[c];
    return u.charAt(0).toUpperCase() + u.slice(1);
  };
  const stateOf = (n: number) =>
    n <= opening ? "Settled before this system" : reportCycles.includes(n) ? "Report filed" : "Nothing filed yet";
  const sameVisits = unlimited ? po.amc_visits_covered == null : visitsNum === po.amc_visits_covered;
  const unchanged =
    cycle === po.billing_cycle && sameVisits && (choices.length ? !isSplit(po) || keep === po.cycle_split_after : !isSplit(po));
  const canSave = !blocker && !!plan && visitsValid && reason.trim().length >= 5 && !unchanged && !saving;
  const keepFrom = (k: number) => schedule[k]?.from;

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/procurement/amc/${po.id}/correct-cycles`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          billing_cycle: cycle,
          ...(choices.length && keep != null ? { keep } : {}),
          amc_visits_covered: unlimited ? null : visitsNum,
          reason: reason.trim(),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(typeof json.error === "string" ? json.error : "Could not save the correction");
        return;
      }
      toast.success(
        choices.length
          ? `Saved. The first ${json.data.keep} cycle${json.data.keep > 1 ? "s stay" : " stays"} as ${json.data.keep > 1 ? "they are" : "it is"}. After that the contract is billed ${BILLING_CYCLE_LABELS[cycle].toLowerCase()}: ${json.data.new_cycles} cycle${json.data.new_cycles > 1 ? "s" : ""} of ${formatCurrency(json.data.unit_cost_per_cycle)}.`
          : `Saved. This contract is now billed ${BILLING_CYCLE_LABELS[cycle].toLowerCase()}: ${json.data.cycle_count} cycle${json.data.cycle_count > 1 ? "s" : ""} of ${formatCurrency(json.data.unit_cost_per_cycle)}.`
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
                  <select value={cycle} onChange={(e) => changeCycle(e.target.value as ServicePoBillingCycle)} className="w-full h-9 px-2 rounded-md border bg-background text-sm">
                    {SERVICE_PO_BILLING_CYCLES.map((c) => {
                      const fits = c === cycle || cycleFits(c);
                      return <option key={c} value={c} disabled={!fits}>{BILLING_CYCLE_LABELS[c]}{fits ? "" : " (does not fit)"}</option>;
                    })}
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

              {choices.length > 0 && (
                <div className="space-y-1.5">
                  <Label>New cycles start from</Label>
                  <select value={keep ?? ""} onChange={(e) => setKeep(Number(e.target.value))} className="w-full h-9 px-2 rounded-md border bg-background text-sm">
                    {choices.map((k) => (
                      <option key={k} value={k} disabled={!planAnyCorrection(po, { cycle, touched, keep: k }).ok}>
                        {keepFrom(k) ? formatDate(keepFrom(k) as string) : `after cycle ${k}`} (after cycle {k}{k === touched ? ", the last one with something filed" : ""})
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-muted-foreground">
                    The first {touched} cycle{touched > 1 ? "s have" : " has"} something filed, so {touched > 1 ? "they" : "it"} cannot move. You can keep more cycles as they are, not fewer. The new cycle has to start on its own boundary, so a longer cycle can need one more kept as it is.
                  </p>
                </div>
              )}

              <div className="rounded-lg border-2 border-blue-200 bg-blue-50/60 px-4 py-3 text-sm text-blue-900">
                <p className="font-medium">
                  {plan?.mode === "running" && keepFrom(plan.keep)
                    ? `Changes start from ${formatDate(keepFrom(plan.keep) as string)}.`
                    : "No cycle has anything filed yet, so the whole contract is re-split."}
                </p>
                <p className="text-xs text-blue-800/80">
                  The contract total of {formatCurrency(plan?.total ?? 0)} is kept.
                  {plan?.mode === "running"
                    ? ` The ${formatCurrency((plan.keptCost ?? 0) * plan.keep)} in the cycles that stay is unchanged; the other ${formatCurrency(plan.newCost * plan.newCount)} is re-split.`
                    : " The cost per cycle is recalculated and the PO line follows."}
                </p>
              </div>

              {plan ? (
                <div>
                  <p className="text-sm font-medium mb-2">How the contract looks after the change</p>
                  <div className="rounded-md border overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b bg-muted/50">
                          <th className="px-3 py-2 text-left font-medium">Cycle</th>
                          <th className="px-3 py-2 text-left font-medium">Dates</th>
                          <th className="px-3 py-2 text-left font-medium">Amount before GST</th>
                          {spread && <th className="px-3 py-2 text-left font-medium">Visits</th>}
                          {plan.mode === "running" && <th className="px-3 py-2 text-left font-medium">Status</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {plan.rows.map((r, i) => (
                          <tr key={r.n} className={`border-b last:border-0 ${r.kept ? "bg-muted/30 text-muted-foreground" : ""}`}>
                            <td className="px-3 py-2 font-medium">{unitOf(r.cycle)} {r.n}</td>
                            <td className="px-3 py-2">{formatDate(r.from)} – {formatDate(r.to)}</td>
                            <td className="px-3 py-2">{formatCurrency(r.amount)}</td>
                            {spread && <td className="px-3 py-2">{spread[i]}</td>}
                            {plan.mode === "running" && (
                              <td className="px-3 py-2 text-xs">{r.kept ? `Stays as it is · ${stateOf(r.n)}` : "New"}</td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {spread && spread.some((n) => n === 0) && (
                    <p className="text-xs text-muted-foreground mt-2">
                      Some cycles have no visit in them. Those still need one report to be paid, as before.
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-sm rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-800">{result.ok ? "" : result.error}</p>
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
