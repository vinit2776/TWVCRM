"use client";

import { useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CheckCircle2, ClipboardList, Receipt, Paperclip, Info, Lock, Pencil } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatCurrency, formatDate } from "@/lib/utils";
import { CYCLE_UNIT_LABEL, partitionBillsByCycle, serviceNextStep } from "@/lib/procurement/amc-billing";
import type { ServicePoBillingCycle } from "@/lib/constants";
import type { PoServiceReport } from "@/types";
import type { ScheduleCycle } from "@/lib/procurement/amc-schedule";
import { ButtonTip } from "@/components/procurement/button-tip";
import { reportEditState } from "@/lib/procurement/service-report-edit";
import { PreApprovedBadge } from "@/components/procurement/pre-approved-badge";

export interface CycleBill {
  id: string;
  bill_number: string;
  total_amount: number;
  approval_status: string;
  payment_status: string;
  service_report_id?: string | null;
  auto_approved?: boolean | null;
}

interface Props {
  /** Background class of the po-type colour bar down the card edge. */
  accentBar?: string;
  status: string;
  terminated: boolean;
  billingCycle: ServicePoBillingCycle | null;
  /** Cycles still to bill here; the full contract is `openingCycles + cycleCount`. */
  cycleCount: number | null;
  /** Cycles billed and settled before the contract was entered here. */
  openingCycles?: number;
  unitCostPerCycle: number | null;
  /** The contract's cycles in order. When a running contract changed its payment cycle, each cycle keeps its own unit and amount. */
  schedule?: ScheduleCycle[];
  reports: PoServiceReport[];
  bills: CycleBill[];
  onRecordReport: () => void;
  onUploadInvoice: () => void;
  onEditInvoice: (billId: string) => void;
  /** Admins can tie a loose invoice to a cycle. */
  canTie?: boolean;
  /** Who may fix a saved report; leave out to hide the button. */
  onFixReport?: (reportId: string, invoicePending: boolean) => void;
  /** Called after a successful tie so the page can reload. */
  onChanged?: () => void;
}

const APPROVAL_BADGE: Record<string, { label: string; cls: string }> = {
  approved: { label: "Approved", cls: "bg-green-100 text-green-800" },
  rejected: { label: "Rejected", cls: "bg-red-100 text-red-800" },
  pending: { label: "Awaiting approval", cls: "bg-yellow-100 text-yellow-800" },
};

const PAYMENT_LABEL: Record<string, string> = {
  paid: "Paid",
  partially_paid: "Part paid",
  unpaid: "Unpaid",
};

const LIFECYCLE_STEPS = [
  { label: "Order placed", owner: "Procurement" },
  { label: "Service report", owner: "Logged on this page" },
  { label: "Invoice", owner: "Procurement uploads" },
  { label: "Approval", owner: "Admin, or automatic" },
  { label: "Payment", owner: "Accounts" },
] as const;

type ChipState = "paid" | "progress" | "current" | "upcoming" | "earlier";

const CHIP_CLASS: Record<ChipState, string> = {
  paid: "bg-green-100 text-green-800 border-green-300",
  progress: "bg-amber-100 text-amber-800 border-amber-300",
  current: "bg-blue-100 text-blue-800 border-blue-500 border-2",
  upcoming: "text-muted-foreground border-border",
  earlier: "bg-muted text-muted-foreground border-border",
};

/** Which of the five lifecycle steps the contract is on; 5 = past the last step. */
function lifecycleStep(next: ReturnType<typeof serviceNextStep>, bills: CycleBill[]): number {
  switch (next.kind) {
    case "not_ordered": return 0;
    case "log_report": return 1;
    case "upload_invoice": return 2;
    case "all_billed":
      if (bills.some((b) => b.approval_status === "pending")) return 3;
      if (bills.some((b) => b.approval_status === "approved" && b.payment_status !== "paid")) return 4;
      return 5;
    default: return -1;
  }
}

/**
 * One place to run a service / AMC contract's billing: a banner naming the next
 * action, and a row per cycle showing its report, invoice and payment together.
 * Replaces a flat activity list in which a rejected-then-resubmitted invoice read
 * as several invoices on the same contract.
 */
export function ServiceCyclesCard({
  accentBar, status, terminated, billingCycle, cycleCount, openingCycles = 0, unitCostPerCycle, schedule = [],
  reports, bills: allBills, onRecordReport, onUploadInvoice, onEditInvoice, canTie, onFixReport, onChanged,
}: Props) {
  // A withdrawn invoice is out of play, so its cycle reads as un-invoiced again.
  const bills = allBills.filter((b) => b.approval_status !== "withdrawn");
  const [tieBill, setTieBill] = useState<CycleBill | null>(null);
  const [tieReportId, setTieReportId] = useState("");
  const [tying, setTying] = useState(false);
  // A contract that changed its payment cycle part-way has two kinds of cycle, so the heading says "cycle".
  const mixed = new Set(schedule.map((c) => c.cycle)).size > 1;
  const unit = mixed ? "cycle" : billingCycle ? CYCLE_UNIT_LABEL[billingCycle] : "cycle";
  const Unit = unit.charAt(0).toUpperCase() + unit.slice(1);
  const unitOf = (n: number) => {
    const c = schedule.find((x) => x.n === n);
    const u = c ? CYCLE_UNIT_LABEL[c.cycle] : unit;
    return u.charAt(0).toUpperCase() + u.slice(1);
  };
  // `cycleCount` is only what is left to bill here; labels speak of the whole contract.
  const total = (cycleCount ?? 0) + openingCycles;
  const sorted = [...reports].sort((a, b) => a.cycle_number - b.cycle_number);
  const billFor = (srId: string) => bills.find((b) => b.service_report_id === srId);
  // Only invoices tied to a report count towards the cycles. A legacy contract
  // (e.g. an AMC first raised as a goods PO) can carry invoices with no cycle;
  // counting them would read as "all cycles invoiced" while a report is still due.
  const { cycleBills, untiedBills } = partitionBillsByCycle(bills, reports.map((r) => r.id));

  const next = serviceNextStep({
    status, terminated,
    reportsFiled: reports.length,
    invoicesFiled: cycleBills.length,
    cycleCount,
    openingCycles,
  });

  const tieTargets = sorted.filter((r) => !bills.some((b) => b.service_report_id === r.id));

  const submitTie = async () => {
    if (!tieBill || !tieReportId) return;
    setTying(true);
    try {
      const res = await fetch(`/api/procurement/bills/${tieBill.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "link_service_report", service_report_id: tieReportId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(typeof json.error === "string" ? json.error : "Couldn't tie the invoice"); return; }
      toast.success(`${tieBill.bill_number} tied to ${unitOf(sorted.find((r) => r.id === tieReportId)?.cycle_number ?? 0).toLowerCase()} ${sorted.find((r) => r.id === tieReportId)?.cycle_number ?? ""}`);
      setTieBill(null);
      setTieReportId("");
      onChanged?.();
    } finally {
      setTying(false);
    }
  };

  const currentStep = lifecycleStep(next, cycleBills);
  const currentCycle = next.kind === "log_report" || next.kind === "upload_invoice" ? next.cycle : null;
  const chipCount = Math.max(total, sorted.length);
  const chips = Array.from({ length: chipCount }, (_, i) => {
    const n = i + 1;
    if (n <= openingCycles) return { n, state: "earlier" as ChipState, text: "settled before this system" };
    const sr = sorted.find((r) => r.cycle_number === n);
    const bill = sr ? billFor(sr.id) : undefined;
    let state: ChipState = "upcoming";
    let text = "not yet due";
    if (bill?.approval_status === "approved" && bill.payment_status === "paid") { state = "paid"; text = "paid"; }
    else if (bill) { state = "progress"; text = bill.approval_status === "approved" ? "awaiting payment" : bill.approval_status === "rejected" ? "invoice rejected" : "awaiting approval"; }
    else if (n === currentCycle) { state = "current"; text = next.kind === "log_report" ? "report due" : "invoice due"; }
    return { n, state, text };
  });

  // One more placeholder row for the cycle after the last report, so the user
  // can see what is coming and why its invoice is locked.
  const upcomingCycle = openingCycles + sorted.length + 1;
  const showUpcoming = total === 0 || upcomingCycle <= total;
  const awaiting = cycleBills.filter((b) => b.approval_status === "pending");

  const banner = (() => {
    switch (next.kind) {
      case "not_ordered":
        return { title: "Mark this PO as ordered to start billing", body: "Service reports and invoices open once the PO is ordered.", action: null };
      case "closed":
        return { title: "This purchase order is closed", body: "No further reports or invoices can be added.", action: null };
      case "terminated":
        return { title: "This contract was terminated", body: "No further reports or invoices can be added.", action: null };
      case "log_report":
        return {
          title: `Next step: upload the visit report for ${unitOf(next.cycle).toLowerCase()} ${next.cycle}${total > 1 ? ` of ${total}` : ""}`,
          body: `One upload records the visit and its report. One visit report is enough to open this ${unitOf(next.cycle).toLowerCase()}'s invoice. Reports for its other visits can follow.`,
          action: (
            <ButtonTip action="report">
              <Button size="sm" className="bg-teal-600 hover:bg-teal-700" onClick={onRecordReport}>
                <ClipboardList className="h-4 w-4 mr-1" /> Upload visit report
              </Button>
            </ButtonTip>
          ),
        };
      case "upload_invoice":
        return {
          title: `Next step: upload the invoice for ${unitOf(next.cycle).toLowerCase()} ${next.cycle}${total > 1 ? ` of ${total}` : ""}`,
          body: `A visit report is in, so you do not need to wait for the other visits. Upload the vendor invoice${(schedule.find((c) => c.n === next.cycle)?.amount ?? unitCostPerCycle) ? ` — up to ${formatCurrency((schedule.find((c) => c.n === next.cycle)?.amount ?? unitCostPerCycle) as number)} for this ${unitOf(next.cycle).toLowerCase()}` : ""}.`,
          action: (
            <Button size="sm" onClick={onUploadInvoice}>
              <Receipt className="h-4 w-4 mr-1" /> Upload invoice
            </Button>
          ),
        };
      case "all_billed":
        return {
          title: total > 0 ? `All ${total} ${unit}${total > 1 ? "s" : ""} are invoiced` : "All cycles are invoiced",
          body: awaiting.length
            ? `${awaiting.map((b) => b.bill_number).join(", ")} ${awaiting.length > 1 ? "are" : "is"} waiting for approval.`
            : "Nothing left to upload. Payment is handled in Finance › Acc Payables.",
          action: null,
        };
    }
  })();

  return (
    <Card className="relative overflow-hidden">
      {accentBar && <span aria-hidden className={`absolute inset-y-0 left-0 w-1 ${accentBar}`} />}
      <CardHeader className="pb-3">
        <div className="flex items-center gap-2">
          <ClipboardList className="h-4 w-4 text-muted-foreground" />
          <CardTitle className="text-base">Billing by {unit}</CardTitle>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {currentStep >= 0 && (
          <div className="rounded-lg border bg-muted/20 p-3 space-y-3">
            <div className="flex items-baseline justify-between gap-2 flex-wrap">
              <p className="text-sm font-medium">How this contract is billed</p>
              {(cycleCount ?? 0) > 1 && <span className="text-xs text-muted-foreground">Steps 2 to 5 repeat for each of the {cycleCount} {unit}s still to bill</span>}
            </div>
            <ol className="grid grid-cols-5 gap-1.5">
              {LIFECYCLE_STEPS.map((st, i) => {
                const done = i < currentStep;
                const now = i === currentStep;
                return (
                  <li key={st.label} className="text-center min-w-0">
                    <div className={`mx-auto mb-1.5 flex h-7 w-7 items-center justify-center rounded-full border text-xs ${
                      done ? "bg-green-100 text-green-700 border-green-300"
                        : now ? "bg-blue-100 text-blue-700 border-blue-500 border-2"
                        : "bg-background text-muted-foreground"}`}>
                      {done ? <CheckCircle2 className="h-4 w-4" /> : i + 1}
                    </div>
                    <p className={`text-xs leading-tight ${now ? "font-semibold text-blue-800" : "font-medium"}`}>{st.label}</p>
                    <p className="hidden sm:block text-[11px] text-muted-foreground mt-0.5 leading-tight">{st.owner}</p>
                    {now && <p className="text-[11px] text-blue-700 mt-0.5">You are here</p>}
                  </li>
                );
              })}
            </ol>
            {chips.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {chips.map((ch) => (
                  <span key={ch.n} title={`${unitOf(ch.n)} ${ch.n}: ${ch.text}`}
                    className={`text-xs px-2.5 py-1 rounded-md border ${CHIP_CLASS[ch.state]}`}>
                    {chips.length <= 4 ? `${unitOf(ch.n)} ${ch.n} · ${ch.text}` : `${unitOf(ch.n).charAt(0)}${ch.n}`}
                  </span>
                ))}
              </div>
            )}
            {chips.length > 4 && (
              <p className="text-[11px] text-muted-foreground">Green is paid, amber is invoiced and in progress, blue is the {unit} you are on, grey is upcoming or settled before this system.</p>
            )}
          </div>
        )}

        <div className="rounded-lg border-2 border-blue-200 bg-blue-50/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-blue-900">{banner.title}</p>
            <p className="text-xs text-blue-800/80 mt-0.5">{banner.body}</p>
          </div>
          {banner.action}
        </div>

        <div className="rounded-md border overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="px-3 py-2.5 text-left font-medium">{Unit}</th>
                <th className="px-3 py-2.5 text-left font-medium">Service report</th>
                <th className="px-3 py-2.5 text-left font-medium">Invoice</th>
                <th className="px-3 py-2.5 text-left font-medium">Payment</th>
              </tr>
            </thead>
            <tbody>
              {openingCycles > 0 && (
                <tr className="border-b bg-muted/30 text-muted-foreground">
                  <td className="px-3 py-2.5" colSpan={4}>
                    <p className="text-xs">
                      {openingCycles === 1 ? `${Unit} 1` : `${Unit}s 1 to ${openingCycles}`} billed and settled before this contract was entered here. Nothing to do.
                    </p>
                  </td>
                </tr>
              )}
              {sorted.map((sr) => {
                const bill = billFor(sr.id);
                const approval = bill ? APPROVAL_BADGE[bill.approval_status] ?? APPROVAL_BADGE.pending : null;
                return (
                  <tr key={sr.id} className="border-b align-top">
                    <td className="px-3 py-2.5">
                      <p className="font-medium">{unitOf(sr.cycle_number)} {sr.cycle_number}</p>
                      <p className="text-xs text-muted-foreground">{formatDate(sr.period_from)} – {formatDate(sr.period_to)}</p>
                    </td>
                    <td className="px-3 py-2.5">
                      {sr.report_file_url ? (
                        <a href={sr.report_file_url} target="_blank" rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
                          <Paperclip className="h-3 w-3" /> View report
                        </a>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs text-green-700">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Recorded
                        </span>
                      )}
                      {onFixReport && reportEditState(bill) !== "locked" && (
                        <ButtonTip action="fixReport">
                          <button type="button" className="mt-1 flex items-center gap-1 text-xs text-primary hover:underline"
                            onClick={() => onFixReport(sr.id, reportEditState(bill) === "invoice_pending")}>
                            <Pencil className="h-3 w-3" /> Fix this report
                          </button>
                        </ButtonTip>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      {bill && approval ? (
                        <div className="space-y-1">
                          <Link href={`/procurement/bills/${bill.id}`} className="font-mono text-xs text-primary hover:underline">
                            {bill.bill_number}
                          </Link>
                          <p className="text-xs text-muted-foreground">{formatCurrency(bill.total_amount)}</p>
                          <div className="flex items-center gap-2">
                            <Badge variant="secondary" className={`text-[10px] ${approval.cls}`}>{approval.label}</Badge>
                            <PreApprovedBadge bill={bill} />
                            {bill.approval_status !== "approved" && (
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                                onClick={() => onEditInvoice(bill.id)}
                              >
                                <Pencil className="h-3 w-3" />
                                {bill.approval_status === "rejected" ? "Correct and resubmit" : "Edit"}
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <span className="text-xs text-amber-700">Invoice due</span>
                          {next.kind === "upload_invoice" && next.cycle === sr.cycle_number && (
                            <button type="button" className="flex items-center gap-1 text-xs text-primary hover:underline" onClick={onUploadInvoice}>
                              <Receipt className="h-3 w-3" /> Upload invoice
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-xs">
                      {bill && bill.approval_status === "approved"
                        ? PAYMENT_LABEL[bill.payment_status] ?? bill.payment_status
                        : <span className="text-muted-foreground">—</span>}
                    </td>
                  </tr>
                );
              })}
              {showUpcoming && !terminated && (
                <tr className="text-muted-foreground">
                  <td className="px-3 py-2.5">
                    <p className="font-medium">{unitOf(upcomingCycle)} {upcomingCycle}</p>
                  </td>
                  <td className="px-3 py-2.5 text-xs">{next.kind === "log_report" ? "Due" : "Not yet due"}</td>
                  <td className="px-3 py-2.5 text-xs">
                    <span className="inline-flex items-center gap-1"><Lock className="h-3 w-3" /> After the report</span>
                  </td>
                  <td className="px-3 py-2.5 text-xs">—</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {untiedBills.length > 0 && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 space-y-1.5">
            <p className="text-sm font-medium text-amber-900">Invoices not tied to a {unit}</p>
            <p className="text-xs text-amber-800">
              These were uploaded before this contract had {unit}ly billing, so they don&apos;t count towards the table above.
              Check each one: a duplicate should be rejected, and a genuine invoice needs to be matched to its {unit}.
            </p>
            <ul className="space-y-1">
              {untiedBills.map((b) => {
                const ap = APPROVAL_BADGE[b.approval_status] ?? APPROVAL_BADGE.pending;
                return (
                  <li key={b.id} className="flex items-center gap-2 text-xs">
                    <Link href={`/procurement/bills/${b.id}`} className="font-mono text-primary hover:underline">{b.bill_number}</Link>
                    <span>{formatCurrency(b.total_amount)}</span>
                    <Badge variant="secondary" className={`text-[10px] ${ap.cls}`}>{ap.label}</Badge>
                    {canTie && b.approval_status !== "rejected" && (
                      <button
                        type="button"
                        className="text-primary hover:underline"
                        onClick={() => { setTieBill(b); setTieReportId(tieTargets[0]?.id ?? ""); }}
                      >
                        Tie to {unit}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
          One invoice per {unit}, uploaded once any visit report in it is in. A rejected invoice is corrected on its own row rather than uploaded again.
        </p>
      </CardContent>
      <Dialog open={!!tieBill} onOpenChange={(o) => { if (!o) { setTieBill(null); setTieReportId(""); } }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Tie {tieBill?.bill_number} to a {unit}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <p className="text-sm text-muted-foreground">
              This counts the invoice ({tieBill ? formatCurrency(tieBill.total_amount) : ""}) against that {unit}. Amounts and approval are not changed.
            </p>
            {tieTargets.length === 0 ? (
              <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2">
                No {unit} is free. Record the service report for the {unit} this invoice covers first, then tie it.
              </p>
            ) : (
              <Select value={tieReportId} onValueChange={setTieReportId}>
                <SelectTrigger><SelectValue placeholder={`Select the ${unit}`} /></SelectTrigger>
                <SelectContent>
                  {tieTargets.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {unitOf(r.cycle_number)} {r.cycle_number} ({formatDate(r.period_from)} – {formatDate(r.period_to)})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTieBill(null)}>Cancel</Button>
            <Button onClick={submitTie} disabled={tying || !tieReportId}>Tie invoice</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
