"use client";

import Link from "next/link";
import { useState } from "react";
import { Paperclip, Receipt, Upload, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonTip } from "@/components/procurement/button-tip";
import { DecideCoverDialog, VendorReportDialog } from "@/components/procurement/breakdown-dialogs";
import { BREAKDOWN_STATE_LABEL, breakdownState, canDecideNow, type BreakdownState } from "@/lib/procurement/amc-breakdown";
import { canRecordServiceReport } from "@/lib/procurement/amc-access";
import { REPAIR_STAGE_LABEL, canRaiseRepairBill, currentRepairBill, repairStage, type RepairBillRef, type RepairStage } from "@/lib/procurement/amc-repair-bill";
import { formatDate } from "@/lib/utils";

export interface BreakdownRow {
  id: string;
  event_date: string;
  issue_description: string;
  cover_status?: "covered" | "unsure" | "not_covered" | null;
  event_type?: string;
  voided_at?: string | null;
  attended_on?: string | null;
  resolution_notes?: string | null;
  parts_replaced?: boolean;
  not_covered_reason?: string | null;
  report_file_url?: string | null;
  asset?: { asset_code: string; name: string } | null;
  /** Only on a not-covered breakdown: the vendor's separate bill for it, status only. */
  repair_bills?: RepairBillRef[];
}

const TONE: Record<BreakdownState, string> = {
  open: "bg-amber-100 text-amber-700",
  check: "bg-amber-100 text-amber-700",
  covered: "bg-green-100 text-green-700",
  not_covered: "bg-purple-100 text-purple-700",
};

const STAGE_TONE: Record<RepairStage, string> = {
  needed: "bg-purple-100 text-purple-700",
  approval: "bg-blue-100 text-blue-700",
  payment: "bg-blue-100 text-blue-700",
  paid: "bg-green-100 text-green-700",
};

export function BreakdownChip({ state, stage }: { state: BreakdownState; stage?: RepairStage }) {
  if (state === "not_covered" && stage) {
    return <span className={`inline-flex items-center text-xs px-2 py-0.5 rounded-full font-medium ${STAGE_TONE[stage]}`}>{REPAIR_STAGE_LABEL[stage]}</span>;
  }
  return <span className={`inline-flex items-center text-xs px-2 py-0.5 rounded-full font-medium ${TONE[state]}`}>{BREAKDOWN_STATE_LABEL[state]}</span>;
}

/** Breakdowns on one contract, each with the one thing it needs next and who does it. */
export function BreakdownRows({ poId, rows, role, onChanged, compact }: {
  poId: string;
  rows: BreakdownRow[];
  role: string | null | undefined;
  onChanged: () => void | Promise<void>;
  /** On a list card: only what still needs someone, no detail. */
  compact?: boolean;
}) {
  const [reportFor, setReportFor] = useState<BreakdownRow | null>(null);
  const [decideFor, setDecideFor] = useState<BreakdownRow | null>(null);

  const shown = rows
    .map((r) => ({ r, state: breakdownState({ event_type: r.event_type ?? "breakdown", cover_status: r.cover_status, voided_at: r.voided_at }) }))
    .filter((x): x is { r: BreakdownRow; state: BreakdownState } => x.state !== null && (!compact || x.state !== "covered"));
  if (shown.length === 0) return null;

  return (
    <div className="space-y-2" onClick={(e) => e.stopPropagation()}>
      {shown.map(({ r, state }) => (
        <div key={r.id} className="rounded-md border p-3 text-left">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <Wrench className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="text-sm font-medium">{r.issue_description}</span>
                <BreakdownChip state={state} stage={state === "not_covered" ? repairStage(r.repair_bills) : undefined} />
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                {r.asset ? `${r.asset.asset_code} · ` : ""}raised {formatDate(r.event_date)}
              </p>
              {!compact && r.report_file_url && (
                <p className="text-xs mt-1">
                  <a href={r.report_file_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                    <Paperclip className="h-3 w-3" /> Vendor&apos;s report
                  </a>
                  {r.attended_on ? ` · attended ${formatDate(r.attended_on)}` : ""}
                  {r.resolution_notes ? ` · ${r.resolution_notes}` : ""}
                  {r.parts_replaced ? " · parts replaced" : ""}
                </p>
              )}
              {state === "not_covered" && (
                <p className="text-xs text-muted-foreground mt-1">
                  Not covered{r.not_covered_reason ? `: ${r.not_covered_reason}` : ""}. The vendor bills this separately. It does not affect the scheduled service report or its payment.
                  {(() => {
                    const bill = currentRepairBill(r.repair_bills);
                    return bill ? (
                      <>{" "}<Link href={`/procurement/bills/${bill.id}`} className="inline-flex items-center gap-1 text-primary hover:underline" onClick={(e) => e.stopPropagation()}>
                        <Receipt className="h-3 w-3" /> Bill {bill.bill_number}
                      </Link></>
                    ) : null;
                  })()}
                </p>
              )}
              {!compact && state === "covered" && <p className="text-xs text-muted-foreground mt-1">Covered by the AMC. No bill, nothing to pay.</p>}
            </div>
            <div className="flex gap-2">
              {state === "open" && canRecordServiceReport(role) && (
                <ButtonTip action="vendorReport"><Button size="sm" onClick={() => setReportFor(r)}><Upload className="h-4 w-4 mr-1" /> Upload vendor&apos;s report</Button></ButtonTip>
              )}
              {state === "not_covered" && repairStage(r.repair_bills) === "needed" && canRaiseRepairBill(role) && (
                <ButtonTip action="repairBill">
                  <Button size="sm" asChild>
                    <Link href={`/procurement/bills/new?repair=${r.id}&amc_po=${poId}`}><Receipt className="h-4 w-4 mr-1" /> Upload repair bill</Link>
                  </Button>
                </ButtonTip>
              )}
              {canDecideNow(state, role) && repairStage(r.repair_bills) === "needed" && (
                <ButtonTip action="decide">
                  <Button size="sm" variant={state === "check" ? "default" : "outline"} onClick={() => setDecideFor(r)}>
                    {state === "check" ? "Decide cover" : "Change"}
                  </Button>
                </ButtonTip>
              )}
            </div>
          </div>
        </div>
      ))}
      <VendorReportDialog open={!!reportFor} onOpenChange={(o) => { if (!o) setReportFor(null); }} poId={poId} event={reportFor} onSaved={onChanged} />
      <DecideCoverDialog open={!!decideFor} onOpenChange={(o) => { if (!o) setDecideFor(null); }} poId={poId} event={decideFor} onSaved={onChanged} />
    </div>
  );
}
