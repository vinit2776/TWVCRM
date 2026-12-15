import type { ServicePoBillingCycle } from "@/lib/constants";
import { countsTowardVisits } from "@/lib/amc-lifecycle";
import { cycleSchedule } from "@/lib/procurement/amc-running";
import type { ServiceReportPo } from "@/lib/procurement/service-report-period";

/**
 * Visit reports and the billing cycle they unlock.
 *
 * A cycle's invoice is unlocked by one `po_service_reports` row. When a cycle holds more than
 * one visit (4 visits a year billed half-yearly = 2 per cycle), that row is only filed once
 * every visit due in the cycle has its own report. Until then each upload is kept as the
 * visit's own report file on its `amc_service_events` row.
 */

/**
 * Visits due in each billing cycle. At least one: a contract with fewer visits than cycles
 * (4 visits, billed monthly) still needs a report per cycle, as it always has.
 */
export function visitsRequiredPerCycle(
  visitsCovered: number | null | undefined,
  totalCycles: number | null | undefined
): number {
  const visits = Number(visitsCovered ?? 0);
  const cycles = Number(totalCycles ?? 0);
  if (visits <= 0 || cycles <= 0 || visits <= cycles) return 1;
  return Math.ceil(visits / cycles);
}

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

/**
 * Visit reports in a cycle. On a contract covering several assets every asset needs its own
 * visits, so the count is the lowest across assets.
 */
export function visitReportsInCycle(
  events: VisitReportEvent[],
  span: { from: string; to: string },
  assetIds: string[]
): number {
  const inCycle = events.filter(
    (e) =>
      !e.voided_at &&
      !!e.report_file_url &&
      countsTowardVisits(e.event_type) &&
      e.event_date >= span.from &&
      e.event_date <= span.to
  );
  if (assetIds.length > 1) {
    const counts = assetIds.map((id) => inCycle.filter((e) => e.asset_id === id).length);
    return Math.min(...counts);
  }
  return inCycle.length;
}

export interface UnlockProgress {
  required: number;
  have: number;
  met: boolean;
}

export function unlockProgress(required: number, have: number): UnlockProgress {
  return { required, have, met: have >= required };
}

/** Plain words for how far a cycle is from unlocking its invoice. */
export function unlockLine(p: UnlockProgress, unit: string): string {
  if (p.met) return `All ${p.required} visit report${p.required > 1 ? "s" : ""} for this ${unit} are in.`;
  const left = p.required - p.have;
  return `${p.have} of ${p.required} visit reports are in for this ${unit}. The invoice unlocks after ${left === 1 ? "the last one" : `${left} more`}.`;
}
