"use client";

import { useState, useMemo, useEffect } from "react";
import { PROPOSAL_MAX_TENURE_MONTHS } from "@/lib/proposal-terms";
import { programmedEscalation } from "@/lib/auto-renewal";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RENEWAL_NOTE_MAX_LENGTH } from "@/lib/renewal-note";
import { ActionFactsStrip } from "@/components/click-confidence/action-tip";
import { CONTRACT_ACTIONS } from "@/lib/click-confidence/contract-actions";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Loader2,
  RefreshCw,
  AlertTriangle,
  ArrowRight,
  ShieldAlert,
  XCircle,
  CalendarX,
  HelpCircle,
} from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { BILLING_CYCLE_LABELS } from "@/lib/constants";
import { formatCurrency, formatDate } from "@/lib/utils";
import { toast } from "sonner";
import { escalateUnitPrice } from "@/lib/line-item-escalation";
import { carryItemsAtFee } from "@/lib/escalation-cycle";
import { defaultCarryIds, type CarryableAddon } from "@/lib/renewal-addons";
import type { Contract } from "@/types";

// ─── Field Help Tooltip ─────────────────────────────────────────────────────

function FieldHelp({ tip }: { tip: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <HelpCircle className="h-3 w-3 text-muted-foreground/60 hover:text-blue-500 cursor-help inline-block ml-1 shrink-0" />
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-[240px] text-xs">
        {tip}
      </TooltipContent>
    </Tooltip>
  );
}

// ─── Renewal Dialog ─────────────────────────────────────────────────────────

interface RenewalDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contract: Contract;
  userRole: string | null;
  onSuccess: () => void;
}

export function ContractRenewalDialog({
  open,
  onOpenChange,
  contract,
  userRole,
  onSuccess,
}: RenewalDialogProps) {
  const [renewing, setRenewing] = useState(false);
  const [tenureMonths, setTenureMonths] = useState(contract.tenure_months);
  const [seats, setSeats] = useState(contract.seats || 1);
  const [billingCycle, setBillingCycle] = useState<string>(contract.billing_cycle || "monthly");
  // Starts from the agreement's escalation, not from a rate that was negotiated
  // for the previous term only.
  const [escalationPct, setEscalationPct] = useState(() => programmedEscalation(contract));
  const [agreedNote, setAgreedNote] = useState("");
  // Recurring add-ons on the contract being renewed, and which of them ride into the next term.
  const [addons, setAddons] = useState<CarryableAddon[]>([]);
  const [carryIds, setCarryIds] = useState<string[]>([]);
  const [startDate, setStartDate] = useState(() => {
    const end = new Date(contract.end_date);
    end.setDate(end.getDate() + 1);
    return end.toISOString().slice(0, 10);
  });

  // Round to nearest Rupee
  const roundToRupee = (n: number) => Math.round(n);

  // A contract that stepped inside its term renews from its last stepped fee, with no
  // extra step on top; the escalation % then drives the renewal's own steps.
  const steppedFee = useMemo(() => {
    if (!contract.escalation_cycle_months) return null;
    const phases = (contract.rate_phases ?? []).slice().sort((a, b) => a.phase_order - b.phase_order);
    return phases.length > 1 ? Number(phases[phases.length - 1].monthly_rate) : null;
  }, [contract.escalation_cycle_months, contract.rate_phases]);
  const currentSubtotal = steppedFee ?? Number(contract.subtotal);
  const multiplier = 1 + escalationPct / 100;

  // Preview: compute escalated subtotal per-item then sum (matches API logic)
  type Item = { unit_price: number; quantity: number; escalates?: boolean };
  const previewSubtotal = useMemo(() => {
    const items = (contract.items || []) as Item[];
    const oldSeats = contract.seats || 1;
    if (steppedFee != null) {
      return carryItemsAtFee(
        items.map((i) => ({ ...i, total: i.unit_price * i.quantity })),
        oldSeats, seats, steppedFee,
      ).reduce((sum, i) => sum + i.total, 0);
    }
    return items.reduce((sum, item) => {
      const newQuantity = item.quantity === oldSeats ? seats : item.quantity;
      const newPrice = escalateUnitPrice(item, multiplier, roundToRupee);
      return sum + newPrice * newQuantity;
    }, 0);
  }, [contract.items, multiplier, seats, contract.seats, steppedFee]);

  const taxPct = Number(contract.tax_percentage || 18);
  const discountPct = Number(contract.discount_percentage || 0);
  const previewDiscount = Math.round(previewSubtotal * (discountPct / 100));
  const previewTaxable = previewSubtotal - previewDiscount;
  const previewTax = Math.round(previewTaxable * (taxPct / 100));
  const previewTotal = previewTaxable + previewTax;

  // Calculate end date preview
  const previewEndDate = useMemo(() => {
    if (!startDate || !tenureMonths) return "";
    const start = new Date(startDate);
    start.setMonth(start.getMonth() + tenureMonths);
    start.setDate(start.getDate() - 1);
    return start.toISOString().split("T")[0];
  }, [startDate, tenureMonths]);

  // Check if escalation needs admin approval (reduction or waiver by non-admin)
  const parentEscPct = programmedEscalation(contract);
  const needsEscalationApproval = userRole !== "admin" && (escalationPct < parentEscPct || escalationPct === 0);

  // Gap calculation
  const gapDays = useMemo(() => {
    if (!startDate) return 0;
    const parentEnd = new Date(contract.end_date).getTime();
    const renewStart = new Date(startDate).getTime();
    return Math.max(0, Math.round((renewStart - parentEnd) / 86_400_000) - 1);
  }, [startDate, contract.end_date]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch(`/api/contracts/${contract.id}/addons`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled || !json) return;
        const list = (json.data || []) as CarryableAddon[];
        setAddons(list);
        setCarryIds(defaultCarryIds(list, contract.end_date));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, contract.id, contract.end_date]);

  const carriedAddonsMonthly = addons
    .filter((a) => carryIds.includes(a.id))
    .reduce((sum, a) => sum + Number(a.amount), 0);

  const handleRenew = async () => {
    setRenewing(true);
    try {
      const res = await fetch(`/api/contracts/${contract.id}/renew`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenure_months: tenureMonths,
          start_date: startDate,
          seats,
          billing_cycle: billingCycle,
          escalation_percentage: escalationPct,
          agreed_note: agreedNote,
          carry_addon_ids: carryIds,
        }),
      });

      if (res.ok) {
        const json = await res.json();
        const hasApproval = json.data.escalation_approval_status === "pending";
        toast.success(
          hasApproval
            ? `Renewal draft created: ${json.data.contract_number} — Escalation approval sent to admin`
            : `Renewal draft created: ${json.data.contract_number}`,
          {
            action: {
              label: "Open",
              onClick: () => window.open(`/contracts/${json.data.id}`, "_blank"),
            },
          }
        );
        if (json.data.addons_carried_error) {
          toast.error(`The renewal was created, but its recurring add-ons were not carried over: ${json.data.addons_carried_error}. Add them from the renewal's page before its first invoice.`);
        }
        onOpenChange(false);
        onSuccess();
      } else {
        const err = await res.json().catch(() => null);
        toast.error(err?.error || "Failed to create renewal");
      }
    } catch {
      toast.error("Network error — please try again");
    }
    setRenewing(false);
  };

  const [showGuide, setShowGuide] = useState(false);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <TooltipProvider delayDuration={200}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RefreshCw className="h-4 w-4" />
            Renew Contract — {contract.contract_number}
          </DialogTitle>
          <DialogDescription className="flex items-center justify-between">
            <span>Negotiate renewal terms. A draft addendum will be created for customer approval.</span>
            <button
              type="button"
              onClick={() => setShowGuide(!showGuide)}
              className="text-[10px] text-blue-600 hover:text-blue-800 underline underline-offset-2 shrink-0 ml-2"
            >
              {showGuide ? "Hide guide" : "First time? Quick guide"}
            </button>
          </DialogDescription>
        </DialogHeader>
        <ActionFactsStrip action={CONTRACT_ACTIONS.renew} />

        {/* Inline walkthrough guide */}
        {showGuide && (
          <div className="rounded-lg border border-blue-200 bg-blue-50/60 px-4 py-3 space-y-2 text-xs text-blue-900">
            <p className="font-semibold flex items-center gap-1.5">
              <HelpCircle className="h-3.5 w-3.5" />
              How Renewal Works
            </p>
            <ol className="list-decimal list-inside space-y-1 text-[11px] leading-relaxed">
              <li><strong>Negotiate</strong> — Adjust escalation %, tenure, seats, and start date below. The rate preview updates live.</li>
              <li><strong>Create Draft</strong> — A new contract is created in Draft status, linked to this one. KYC and facilities carry over.</li>
              <li><strong>Addendum</strong> — Generate an addendum from the draft for the customer to sign (no full re-signing needed).</li>
              <li><strong>Activate</strong> — Once signed, activate the renewal. The current contract moves to &quot;Renewed&quot; status automatically.</li>
            </ol>
            <p className="text-[10px] text-blue-700">
              💡 Hover over <HelpCircle className="h-2.5 w-2.5 inline" /> icons next to fields for specific guidance.
            </p>
          </div>
        )}

        <div className="space-y-4 max-h-[65vh] overflow-y-auto pr-1">
          {/* Rate Negotiation */}
          <div className="rounded-md border bg-muted/30 p-4 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Rate Negotiation</p>
            <div className="grid grid-cols-3 gap-3 items-end">
              <div className="space-y-1">
                <Label className="text-xs">Escalation %<FieldHelp tip="Annual rate increase applied to each line marked Escalates. Lines marked fixed (such as maintenance) stay as they are. Set to 0 for no change. The escalated rate is rounded to the nearest ₹1." /></Label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step={0.5}
                  value={escalationPct}
                  onChange={(e) => setEscalationPct(parseFloat(e.target.value) || 0)}
                  className="h-9"
                />
                <p className="text-[10px] text-muted-foreground">
                  Agreement: {parentEscPct}%. A different rate applies to this term only.
                  {steppedFee != null && ` The renewal starts at the last stepped fee, with no further step at renewal; this % drives its own steps every ${contract.escalation_cycle_months} months.`}
                </p>
              </div>
              <div className="text-center pb-2">
                <ArrowRight className="h-4 w-4 text-muted-foreground mx-auto" />
              </div>
              <div className="text-right pb-1">
                <p className="text-xs text-muted-foreground">Renewed Rate</p>
                <p className="font-mono font-bold text-lg text-primary">{formatCurrency(previewSubtotal)}</p>
              </div>
            </div>
            <Separator />
            <div className="grid grid-cols-3 gap-2 text-xs text-center">
              <div>
                <p className="text-muted-foreground">Current</p>
                <p className="font-mono font-semibold">{formatCurrency(currentSubtotal)}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Change</p>
                <p className={`font-mono font-semibold ${previewSubtotal > currentSubtotal ? "text-red-600" : previewSubtotal < currentSubtotal ? "text-green-600" : ""}`}>
                  {previewSubtotal >= currentSubtotal ? "+" : ""}{formatCurrency(previewSubtotal - currentSubtotal)}
                </p>
              </div>
              <div>
                <p className="text-muted-foreground">Total (incl. tax)</p>
                <p className="font-mono font-semibold">{formatCurrency(previewTotal)}</p>
              </div>
            </div>
            {(contract.items || []).some((i) => i.escalates === false) && (
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-muted-foreground border-b">
                    <th className="py-1 text-left font-normal">Item</th>
                    <th className="py-1 text-right font-normal">Current</th>
                    <th className="py-1 text-right font-normal">Renewal</th>
                  </tr>
                </thead>
                <tbody>
                  {(contract.items || []).map((item, idx) => {
                    const q = item.quantity === (contract.seats || 1) ? seats : item.quantity;
                    return (
                      <tr key={idx} className="border-b last:border-b-0">
                        <td className="py-1">
                          {item.description}
                          {item.escalates === false && <span className="ml-1 text-amber-700">(fixed)</span>}
                        </td>
                        <td className="py-1 text-right font-mono">{formatCurrency(item.unit_price * item.quantity)}</td>
                        <td className="py-1 text-right font-mono">
                          {formatCurrency(escalateUnitPrice(item, multiplier, roundToRupee) * q)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            <p className="text-[10px] text-muted-foreground text-center">
              Rates rounded to nearest ₹1 for cleaner invoicing
            </p>
          </div>

          {/* Recurring add-ons: never escalated, so they are chosen separately from the fee. */}
          {addons.length > 0 && (
            <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50/50 p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Recurring add-ons carried into the next term
              </p>
              {addons.map((a) => {
                const state = !a.is_active
                  ? "Paused"
                  : a.effective_until && a.effective_until < contract.end_date
                    ? `Ends ${formatDate(a.effective_until)}`
                    : "Running";
                return (
                  <label key={a.id} className="flex items-start gap-2 text-sm cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={carryIds.includes(a.id)}
                      onChange={(e) =>
                        setCarryIds((ids) => (e.target.checked ? [...ids, a.id] : ids.filter((id) => id !== a.id)))
                      }
                    />
                    <span className="flex-1">
                      <span className="font-medium">{a.description}</span>{" "}
                      <span className="text-xs text-muted-foreground">({state})</span>
                      <span className="block text-xs text-muted-foreground">
                        {formatCurrency(Number(a.amount))} + GST per month, same amount (not escalated)
                        {startDate && previewEndDate && ` · ${formatDate(startDate)} to ${formatDate(previewEndDate)}`}
                      </span>
                    </span>
                  </label>
                );
              })}
              <p className="text-xs text-muted-foreground">
                Next term, before GST: monthly fee {formatCurrency(previewSubtotal)} + add-ons {formatCurrency(carriedAddonsMonthly)} ={" "}
                <span className="font-medium text-foreground">{formatCurrency(previewSubtotal + carriedAddonsMonthly)}</span>.
                An add-on left unticked stops when this term ends.
              </p>
            </div>
          )}

          {/* Renewal Terms */}
          <div className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Renewal Terms</p>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs" htmlFor="renewal-tenure">Tenure (months)<FieldHelp tip="Duration of the renewal contract (1–60 months)." /></Label>
                <Select
                  value={String(tenureMonths)}
                  onValueChange={(v) => setTenureMonths(parseInt(v) || contract.tenure_months)}
                >
                  <SelectTrigger id="renewal-tenure" className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: PROPOSAL_MAX_TENURE_MONTHS }, (_, i) => i + 1).map((m) => (
                      <SelectItem key={m} value={String(m)}>
                        {m} month{m !== 1 ? "s" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs" htmlFor="renewal-seats">Seats<FieldHelp tip="Number of seats in the renewal. Changing seats may affect the security deposit requirement." /></Label>
                <Input
                  id="renewal-seats"
                  type="number"
                  min={1}
                  max={500}
                  value={seats}
                  onChange={(e) => setSeats(parseInt(e.target.value) || 1)}
                  className="h-9"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs" htmlFor="renewal-billing">Billing Cycle<FieldHelp tip="How often invoices are generated. Changing the cycle does not change the total monthly rate." /></Label>
                <Select value={billingCycle} onValueChange={setBillingCycle}>
                  <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Object.entries(BILLING_CYCLE_LABELS).map(([val, label]) => (
                      <SelectItem key={val} value={val}>{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs" htmlFor="renewal-start">Start Date<FieldHelp tip="Defaults to the day after the current contract ends. Changing this may create a gap — the member won't have an active contract during the gap." /></Label>
                <Input
                  id="renewal-start"
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="h-9"
                />
              </div>
            </div>
            {previewEndDate && (
              <p className="text-xs text-muted-foreground">
                Period: {formatDate(startDate)} → {formatDate(previewEndDate)} ({tenureMonths} months)
              </p>
            )}
            <div className="space-y-1">
              <Label className="text-xs" htmlFor="renewal-agreed-note">
                What was agreed (optional)
                <FieldHelp tip="Internal note on the negotiation, for example why the increase was reduced or what the customer gave in return. Shown to admins on the lead's Value tab. Never appears on the agreement or invoices." />
              </Label>
              <Textarea
                id="renewal-agreed-note"
                value={agreedNote}
                onChange={(e) => setAgreedNote(e.target.value)}
                maxLength={RENEWAL_NOTE_MAX_LENGTH}
                rows={2}
                placeholder="Held the rate in return for two more seats and a 12-month term"
                className="text-sm"
              />
              <p className="text-right text-[10px] text-muted-foreground">
                {agreedNote.length} / {RENEWAL_NOTE_MAX_LENGTH}
              </p>
            </div>
          </div>

          {/* Gap Warning */}
          {gapDays > 0 && (
            <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2.5 flex items-start gap-2">
              <CalendarX className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-800">
                <p className="font-semibold">{gapDays}-day gap between contracts</p>
                <p>
                  Current contract ends {formatDate(contract.end_date)}, renewal starts {formatDate(startDate)}.
                  The member will have no active contract during this gap.
                </p>
              </div>
            </div>
          )}

          {/* Seats change warning */}
          {seats !== (contract.seats || 1) && (
            <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800 flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              Seats changing from {contract.seats || 1} → {seats}. Deposit shortfall may apply.
            </div>
          )}

          {/* Escalation approval warning */}
          {needsEscalationApproval && (
            <div className="rounded-md border border-purple-200 bg-purple-50 px-3 py-2.5 flex items-start gap-2">
              <ShieldAlert className="h-4 w-4 text-purple-600 shrink-0 mt-0.5" />
              <div className="text-xs text-purple-800">
                <p className="font-semibold">Admin Approval Required</p>
                <p>
                  {escalationPct === 0
                    ? "Waiving escalation entirely requires admin approval."
                    : `Reducing escalation from ${parentEscPct}% to ${escalationPct}% requires admin approval.`
                  }{" "}
                  The draft will be created with the proposed rate, but the admin must approve before the contract can be activated.
                </p>
              </div>
            </div>
          )}

          {/* What happens */}
          <div className="rounded-md border border-muted bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground space-y-1">
            <p className="font-semibold text-foreground">What happens:</p>
            <ul className="list-disc list-inside space-y-0.5">
              <li>A <strong>draft</strong> renewal contract is created with the negotiated terms</li>
              {needsEscalationApproval && (
                <li className="text-purple-700">An <strong>approval request</strong> is sent to the admin for the reduced/waived escalation</li>
              )}
              <li>KYC documents, space allocations, and facilities carry over</li>
              <li>Security deposit rolls forward — no re-collection needed</li>
              <li>Current contract stays <strong>active</strong> until the renewal is activated</li>
              <li>An addendum can be generated for customer sign-off</li>
            </ul>
          </div>

          {userRole === "admin" && (
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <ShieldAlert className="h-3 w-3" />
              Escalation can also be waived entirely after the draft is created.
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleRenew} disabled={renewing}>
            {renewing ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Creating...
              </>
            ) : (
              <>
                <RefreshCw className="mr-2 h-4 w-4" />
                Create Renewal Draft
              </>
            )}
          </Button>
        </DialogFooter>
        </TooltipProvider>
      </DialogContent>
    </Dialog>
  );
}

// ─── Decline Renewal Dialog ─────────────────────────────────────────────────

interface DeclineDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contract: Contract;
  onSuccess: () => void;
}

export function DeclineRenewalDialog({
  open,
  onOpenChange,
  contract,
  onSuccess,
}: DeclineDialogProps) {
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");

  const handleDecline = async () => {
    if (!reason.trim()) {
      toast.error("Please provide a reason for declining");
      return;
    }
    setDeclining(true);
    try {
      const res = await fetch(`/api/contracts/${contract.id}/decline-renewal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() }),
      });

      if (res.ok) {
        toast.success("Renewal declined");
        setReason("");
        onOpenChange(false);
        onSuccess();
      } else {
        const err = await res.json().catch(() => null);
        toast.error(err?.error || "Failed to decline renewal");
      }
    } catch {
      toast.error("Network error — please try again");
    }
    setDeclining(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-destructive">
            <XCircle className="h-4 w-4" />
            Decline Renewal
          </DialogTitle>
          <DialogDescription>
            Record that the customer has declined to renew {contract.contract_number}.
            This does not terminate the contract.
          </DialogDescription>
        </DialogHeader>
        <ActionFactsStrip action={CONTRACT_ACTIONS.decline} />

        <div className="space-y-2">
          <Label htmlFor="decline-reason">
            Reason <span className="text-destructive">*</span>
          </Label>
          <Textarea
            id="decline-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g., Customer relocating, switching to competitor, downsizing..."
            rows={3}
          />
        </div>

        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <p>
            <strong>Note:</strong> This only records the customer&apos;s decision. The contract
            will continue until its end date. No further renewal reminders will be sent.
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={handleDecline}
            disabled={declining || !reason.trim()}
          >
            {declining ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Declining...
              </>
            ) : (
              "Decline Renewal"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Cancel Renewal Dialog (for a renewal already in progress) ─────────────

interface CancelRenewalDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contract: Contract;
  renewalDraft: { id: string; contract_number: string } | null;
  onSuccess: () => void;
}

export function CancelRenewalDialog({
  open,
  onOpenChange,
  contract,
  renewalDraft,
  onSuccess,
}: CancelRenewalDialogProps) {
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");

  const handleCancel = async () => {
    if (!reason.trim()) {
      toast.error("Please provide a reason for cancelling");
      return;
    }
    setCancelling(true);
    try {
      const res = await fetch(`/api/contracts/${contract.id}/cancel-renewal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() }),
      });

      const json = await res.json().catch(() => null);
      if (res.ok) {
        toast.success(json?.message || "Renewal cancelled");
        setReason("");
        onOpenChange(false);
        onSuccess();
      } else {
        toast.error(json?.error || "Failed to cancel renewal");
      }
    } catch {
      toast.error("Network error — please try again");
    }
    setCancelling(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-destructive">
            <XCircle className="h-4 w-4" />
            Cancel Renewal
          </DialogTitle>
          <DialogDescription>
            {renewalDraft
              ? <>This deletes the renewal draft <strong>{renewalDraft.contract_number}</strong> and any escalation
                  approval pending on it. {contract.contract_number} will not continue past its current term.</>
              : <>This cancels the renewal in progress on {contract.contract_number}.</>}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <Label htmlFor="cancel-renewal-reason">
            Reason <span className="text-destructive">*</span>
          </Label>
          <Textarea
            id="cancel-renewal-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g., Customer confirmed they are not renewing..."
            rows={3}
          />
        </div>

        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <p>
            <strong>Note:</strong> Only a still-draft renewal can be cancelled this way. If it has
            already been sent to the customer, reject it from the renewal draft itself instead.
          </p>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Back
          </Button>
          <Button
            variant="destructive"
            onClick={handleCancel}
            disabled={cancelling || !reason.trim()}
          >
            {cancelling ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Cancelling...
              </>
            ) : (
              "Cancel Renewal"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Escalation Waiver Section (inline, for admin on renewal drafts) ────────

interface EscalationWaiverProps {
  contractId: string;
  escalationWaived: boolean;
  waiverReason: string | null;
  userRole: string | null;
  onSuccess: () => void;
}

export function EscalationWaiverSection({
  contractId,
  escalationWaived,
  waiverReason,
  userRole,
  onSuccess,
}: EscalationWaiverProps) {
  const [loading, setLoading] = useState(false);
  const [reason, setReason] = useState("");
  const [showForm, setShowForm] = useState(false);

  if (userRole !== "admin") return null;

  const handleToggle = async (waive: boolean) => {
    if (waive && !reason.trim()) {
      toast.error("Please provide a waiver reason");
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`/api/contracts/${contractId}/renew`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          waive_escalation: waive,
          waiver_reason: waive ? reason.trim() : undefined,
        }),
      });

      if (res.ok) {
        toast.success(waive ? "Escalation waived — prices restored to parent rates" : "Escalation re-applied");
        setShowForm(false);
        setReason("");
        onSuccess();
      } else {
        const err = await res.json().catch(() => null);
        toast.error(err?.error || "Failed to update escalation waiver");
      }
    } catch {
      toast.error("Network error");
    }
    setLoading(false);
  };

  return (
    <div className="border border-dashed border-amber-300 rounded-lg p-3 bg-amber-50/50 space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-xs font-semibold text-amber-800 flex items-center gap-1">
          <ShieldAlert className="h-3 w-3" />
          Escalation Waiver (Admin)
        </p>
        {escalationWaived && (
          <Badge variant="secondary" className="bg-amber-100 text-amber-800 text-[10px]">
            Waived
          </Badge>
        )}
      </div>

      {escalationWaived ? (
        <div className="space-y-1.5">
          <p className="text-xs text-amber-700">
            Reason: <span className="font-medium">{waiverReason}</span>
          </p>
          <Button
            size="sm"
            variant="outline"
            className="text-xs h-7"
            disabled={loading}
            onClick={() => handleToggle(false)}
          >
            {loading && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
            Re-apply Escalation
          </Button>
        </div>
      ) : !showForm ? (
        <button
          className="text-xs text-amber-700 underline hover:text-amber-900"
          onClick={() => setShowForm(true)}
        >
          Waive escalation for this renewal
        </button>
      ) : (
        <div className="space-y-2">
          <Input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Reason for waiving escalation..."
            className="text-sm h-8"
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              className="text-xs h-7 border-amber-400 text-amber-800 hover:bg-amber-100"
              disabled={!reason.trim() || loading}
              onClick={() => handleToggle(true)}
            >
              {loading && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
              Waive Escalation
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-xs h-7"
              onClick={() => { setShowForm(false); setReason(""); }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
