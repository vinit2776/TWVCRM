import type { ServicePoBillingCycle } from "@/lib/constants";
import { countsTowardVisits } from "@/lib/amc-lifecycle";
import { cycleSchedule } from "@/lib/procurement/amc-running";
import type { ServiceReportPo } from "@/lib/procurement/service-report-period";

/**
 * Visit reports and the payment cycle they unlock.
 *
 * Payment cycle (how often the vendor bills) and service visits (how often the vendor comes) are
 * separate numbers. A cycle's invoice is unlocked by one `po_service_reports` row, filed as soon
 * as any one visit in the cycle has a report. The other visits in it still get their own report
 * on their `amc_service_events` row, but payment does not wait for them.
 */

export interface CycleOfDatePo extends ServiceReportPo {
  billing_cycle?: string | null;
}

/** The cycle a visit date falls in, or null when it is outside the contract term. */
export function cycleOfDate(po: CycleOfDatePo, date: string): { n: number; from: string; to: string } | null {
  const start = po.amc_start_date ?? po.service_start_date ?? null;
  const end = po.amc_end_date ?? null;
  if (!start || !end || !po.billing_cycle) return null;
  return cycleSchedule(start, end, po.billing_cycle as ServicePoBillingCycle).find((c) => date >= c.from && date <= c.to) ?? null;
}

export interface VisitReportEvent {
  asset_id?: string | null;
  event_type: string;
  event_date: string;
  report_file_url?: string | null;
  voided_at?: string | null;
}

/** Visit reports in a cycle, counting any asset. One is enough to unlock the cycle's invoice. */
export function visitReportsInCycle(events: VisitReportEvent[], span: { from: string; to: string }): number {
  return events.filter(
    (e) =>
      !e.voided_at &&
      !!e.report_file_url &&
      countsTowardVisits(e.event_type) &&
      e.event_date >= span.from &&
      e.event_date <= span.to
  ).length;
}

/** Counted visits with no report file yet. They never hold up payment. */
export function visitsWithoutReport(events: Array<Pick<VisitReportEvent, "event_type" | "report_file_url" | "voided_at">>): number {
  return events.filter((e) => !e.voided_at && !e.report_file_url && countsTowardVisits(e.event_type)).length;
}

/** Plain words for the receipt after a visit report is saved. */
export function unlockLine(unlockedNow: boolean, unit: string): string {
  return unlockedNow
    ? `A visit report is in, so this ${unit}'s invoice can be uploaded now. Reports for the other visits can follow; payment does not wait for them.`
    : `This ${unit}'s invoice was already open. Reports for the other visits are kept on their visits.`;
}

/**
 * How many visits fall in each payment cycle if the visits are spread evenly: 4 visits over
 * 2 cycles is [2, 2], 5 over 2 is [2, 3], 4 over 12 is mostly zeros. A cycle with none still
 * needs one report to be paid, as every cycle always has.
 */
export function visitsPerCycle(cycles: number, visits: number): number[] {
  if (cycles <= 0 || visits < 0) return [];
  return Array.from({ length: cycles }, (_, i) => Math.floor(((i + 1) * visits) / cycles) - Math.floor((i * visits) / cycles));
}
