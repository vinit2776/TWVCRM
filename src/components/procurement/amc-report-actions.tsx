"use client";

import { useState } from "react";
import { Loader2, Paperclip, Upload, Wrench } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AmcEventDialog } from "@/components/procurement/amc-event-dialog";
import { ServiceReportDialog } from "@/components/procurement/service-report-dialog";
import { countedVisitsByAsset } from "@/lib/procurement/amc-lines";
import { CYCLE_UNIT_LABEL } from "@/lib/procurement/amc-billing";
import type { AmcReportState } from "@/lib/procurement/amc-report-state";
import type { ServicePoBillingCycle } from "@/lib/constants";
import { formatDate } from "@/lib/utils";

export interface ReportRow {
  id: string;
  po_number: string;
  amc_start_date: string | null;
  amc_end_date: string | null;
  service_start_date?: string | null;
  billing_cycle: ServicePoBillingCycle | null;
  cycle_count: number | null;
  opening_cycles?: number;
  amc_visits_covered: number | null;
  amc_visits_used: number;
  service_reports: Array<{ id: string; cycle_number: number; service_date: string | null; period_to: string | null; report_file_url: string | null }>;
  report_state: AmcReportState | null;
}

/** The one line that says what a contract needs next. */
export function ReportStateChip({ row }: { row: ReportRow }) {
  const s = row.report_state;
  if (!s) return null;
  const unit = row.billing_cycle ? CYCLE_UNIT_LABEL[row.billing_cycle] : "cycle";
  const tone = {
    red: "bg-red-100 text-red-700",
    amber: "bg-amber-100 text-amber-700",
    blue: "bg-blue-100 text-blue-700",
    green: "bg-green-100 text-green-700",
    gray: "bg-gray-100 text-gray-600",
  };
  const cap = unit.charAt(0).toUpperCase() + unit.slice(1);
  const cycleTag = s.next ? `${cap} ${s.next.cycle}${s.next.total ? ` of ${s.next.total}` : ""} · ` : "";
  const [colour, label]: [keyof typeof tone, string] =
    s.next && s.next.overdueDays > 0 ? ["red", `${cycleTag}report overdue ${s.next.overdueDays}d`]
    : s.next?.started ? ["amber", s.next.to ? `${cycleTag}report due by ${formatDate(s.next.to)}` : `${cycleTag}report due`]
    : s.bill === "rejected" ? ["red", "Invoice rejected"]
    : s.invoiceDue ? ["amber", "Invoice due"]
    : s.bill === "approval" ? ["blue", "Invoice awaiting approval"]
    : s.bill === "payment" ? ["blue", "With Accounts"]
    : s.next?.from ? ["gray", `${cycleTag}report from ${formatDate(s.next.from)}`]
    : ["green", "All reports in"];
  return <span className={`inline-flex items-center text-xs px-2 py-0.5 rounded-full font-medium ${tone[colour]}`}>{label}</span>;
}

interface Props {
  row: ReportRow;
  canRecord: boolean;
  /** For people who work from this list only and never open the order. */
  showCallButton: boolean;
  assets: Array<{ id: string; name: string; asset_code: string }>;
  defaultAssetId: string | null;
  onChanged: () => void;
}

export function AmcReportActions({ row, canRecord, showCallButton, assets, defaultAssetId, onChanged }: Props) {
  const [reportOpen, setReportOpen] = useState(false);
  const [events, setEvents] = useState<Array<{ asset_id: string | null; event_type: string }> | null>(null);
  const [callOpen, setCallOpen] = useState(false);
  const [loadingCall, setLoadingCall] = useState(false);

  const next = row.report_state?.next;

  const openCall = async () => {
    setLoadingCall(true);
    try {
      const res = await fetch(`/api/procurement/amc/${row.id}/events`);
      if (!res.ok) throw new Error();
      const json = await res.json();
      setEvents(json.data ?? []);
      setCallOpen(true);
    } catch {
      toast.error("Couldn't open the visit form");
    } finally {
      setLoadingCall(false);
    }
  };

  return (
    // The card behind is clickable; nothing in here (dialogs included) should open the contract.
    <div className="flex flex-col items-end gap-1.5" onClick={(e) => e.stopPropagation()}>
      {canRecord && next && (
        <Button size="sm" variant={next.started ? "default" : "outline"} onClick={() => setReportOpen(true)}>
          <Upload className="h-4 w-4 mr-1" /> Upload report #{next.cycle}
        </Button>
      )}
      {showCallButton && row.report_state && (
        <Button size="sm" variant="outline" onClick={openCall} disabled={loadingCall}>
          {loadingCall ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Wrench className="h-4 w-4 mr-1" />}
          Log visit or call
        </Button>
      )}
      {row.service_reports.filter((r) => r.report_file_url).map((r) => (
        <a key={r.id} href={r.report_file_url!} target="_blank" rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
          <Paperclip className="h-3 w-3" /> View report {r.cycle_number}
        </a>
      ))}

      <ServiceReportDialog open={reportOpen} onOpenChange={setReportOpen} po={row} reports={row.service_reports} onSaved={onChanged} />
      {events && (
        <AmcEventDialog
          open={callOpen}
          onOpenChange={setCallOpen}
          poId={row.id}
          eventNumber={events.length + 1}
          visitsCovered={row.amc_visits_covered}
          visitsUsed={row.amc_visits_used}
          defaultAssetId={defaultAssetId}
          poAssets={assets}
          perAssetUsed={countedVisitsByAsset(events, assets.map((a) => a.id))}
          onSuccess={onChanged}
        />
      )}
    </div>
  );
}
