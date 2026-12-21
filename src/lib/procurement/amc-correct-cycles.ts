import { BILLING_CYCLE_MONTHS, type ServicePoBillingCycle } from "@/lib/constants";
import { cyclesBetween } from "@/lib/procurement/amc-billing";
import { cycleSchedule } from "@/lib/procurement/amc-running";
import { fullContractValue, isSplit, planRunningCorrection, poSchedule, type PlanRow, type SchedulePo } from "@/lib/procurement/amc-schedule";

/**
 * Correcting the payment cycle and visits of an AMC that was set up before the two were split.
 *
 * A cycle that already has a report, a visit report, an invoice or an opening entry stays exactly as
 * it is. A contract with none of these is re-split whole; otherwise the cycles after the last filed
 * one are re-split from a chosen start point. The contract total never changes.
 */

export const CORRECT_CYCLES_ROLES = ["admin", "manager", "office_admin"] as const;

export function canCorrectCycles(role: string | null | undefined): boolean {
  return !!role && (CORRECT_CYCLES_ROLES as readonly string[]).includes(role);
}

export interface CorrectionRow {
  n: number;
  from: string;
  to: string;
  amount: number;
}

export type CorrectionPlan =
  | { ok: true; count: number; perCycle: number; rows: CorrectionRow[] }
  | { ok: false; error: string };

const money = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** The new cycles and what each costs, or why this split cannot be made. */
export function planCorrection(a: {
  start: string | null | undefined;
  end: string | null | undefined;
  cycle: ServicePoBillingCycle;
  /** Contract total before GST. It does not change. */
  total: number;
}): CorrectionPlan {
  if (!a.start || !a.end) return { ok: false, error: "Set the contract's start and end dates first." };
  const count = cyclesBetween(a.start, a.end, a.cycle);
  if (!count || count < 1) return { ok: false, error: "The contract dates do not make a whole cycle." };
  const totalPaise = Math.round(a.total * 100);
  if (totalPaise <= 0) return { ok: false, error: "The contract has no value to split." };
  if (totalPaise % count !== 0) {
    const per = Math.round(totalPaise / count) / 100;
    return {
      ok: false,
      error: `${money(a.total)} does not split evenly into ${count} cycles (${money(per)} each would be ${money(Math.abs(per * count - a.total))} off). Pick another payment cycle.`,
    };
  }
  const perCycle = totalPaise / count / 100;
  const rows = cycleSchedule(a.start, a.end, a.cycle, null).map((c) => ({ n: c.n, from: c.from, to: c.to, amount: perCycle }));
  return { ok: true, count, perCycle, rows };
}

/** Visits spread over the cycles by their length in months, so 4 visits over 2 cycles is 2 and 2. */
export function spreadVisits(visits: number, cycle: ServicePoBillingCycle, count: number): number[] {
  if (count <= 0 || visits < 0) return [];
  const per = BILLING_CYCLE_MONTHS[cycle] ?? 12;
  const months = count * per;
  let prev = 0;
  return Array.from({ length: count }, (_, i) => {
    const upto = Math.round((visits * (i + 1) * per) / months);
    const d = upto - prev;
    prev = upto;
    return d;
  });
}

export interface BlockerFacts {
  terminated: boolean;
  poStatus: string;
  /** The highest cycle number with an opening entry or a service report; 0 when nothing is filed. */
  touched: number;
  /** Cycles in the contract as it stands. */
  totalCycles: number;
  /** Cycles that kept the old payment cycle after an earlier change; null when never changed. */
  splitAfter: number | null;
  /** Invoices on the contract that are not withdrawn. */
  bills: number;
  visitsUsed: number;
  newVisits: number | null;
}

/** Why this contract cannot be corrected here, in words for the person pressing the button; null when it can. */
export function correctionBlocker(f: BlockerFacts): string | null {
  if (f.terminated) return "This contract was terminated, so it cannot be changed.";
  if (f.poStatus !== "ordered") return "Only a contract that is ordered can be corrected.";
  if (f.splitAfter != null && f.touched > f.splitAfter) {
    return "This contract was already changed once, and its new cycles have a report. A contract can be changed once.";
  }
  if (f.splitAfter == null && f.touched > 0 && f.touched >= f.totalCycles) {
    return "Every cycle of this contract already has something filed, so there is nothing left to change.";
  }
  if (f.touched === 0 && f.bills > 0) return "An invoice is already filed against this contract without a report, so its cycles cannot be re-split.";
  if (f.newVisits != null && f.newVisits < f.visitsUsed) {
    return `Visits cannot go below the ${f.visitsUsed} already used.`;
  }
  return null;
}

/** Highest cycle number that has an opening entry or a service report. */
export function touchedCycles(openingCycles: number, reportCycles: number[]): number {
  return Math.max(0, openingCycles, ...reportCycles);
}

/** Where the new cycles may start: after this many cycles stay as they are. Empty when the whole contract is re-split. */
export function keepChoices(po: SchedulePo, touched: number): number[] {
  if (touched === 0) return [];
  const max = isSplit(po) ? (po.cycle_split_after as number) : poSchedule(po).length - 1;
  const out: number[] = [];
  for (let k = touched; k <= max; k++) out.push(k);
  return out;
}

/** The first start point at or after `from` where `cycle` splits the rest of the contract cleanly. */
export function firstFittingKeep(po: SchedulePo, touched: number, cycle: ServicePoBillingCycle, from?: number): number | null {
  const choices = keepChoices(po, touched).filter((k) => k >= (from ?? 0));
  return choices.find((k) => planRunningCorrection(po, { cycle, keep: k }).ok) ?? null;
}

export interface AnyPlan {
  mode: "whole" | "running";
  keep: number;
  rows: PlanRow[];
  /** Cost of each new cycle, and how many new cycles there are. */
  newCost: number;
  newCount: number;
  keptCost: number | null;
  keptCycle: ServicePoBillingCycle | null;
  total: number;
}

/** The plan for either case, so the dialog and the server agree. */
export function planAnyCorrection(
  po: SchedulePo,
  a: { cycle: ServicePoBillingCycle; touched: number; keep: number | null }
): { ok: true; plan: AnyPlan } | { ok: false; error: string } {
  const total = fullContractValue(po);
  if (total == null) return { ok: false, error: "This contract has no dates or cost to split." };
  if (a.touched === 0) {
    const start = po.amc_start_date ?? po.service_start_date;
    const p = planCorrection({ start, end: po.amc_end_date, cycle: a.cycle, total });
    if (!p.ok) return p;
    return {
      ok: true,
      plan: {
        mode: "whole",
        keep: 0,
        rows: p.rows.map((r) => ({ ...r, cycle: a.cycle, kept: false })),
        newCost: p.perCycle,
        newCount: p.count,
        keptCost: null,
        keptCycle: null,
        total,
      },
    };
  }
  if (a.keep == null) return { ok: false, error: "Choose where the new cycles start." };
  if (a.keep < a.touched) return { ok: false, error: "Cycles that already have something filed cannot be changed." };
  const r = planRunningCorrection(po, { cycle: a.cycle, keep: a.keep });
  if (!r.ok) return r;
  return {
    ok: true,
    plan: { mode: "running", keep: r.keep, rows: r.rows, newCost: r.newCost, newCount: r.newCount, keptCost: r.keptCost, keptCycle: r.keptCycle, total },
  };
}

/** Visits spread over uneven cycles by their length in months. */
export function spreadVisitsOver(visits: number, rows: Array<{ cycle: ServicePoBillingCycle }>): number[] {
  const months = rows.reduce((sum, r) => sum + (BILLING_CYCLE_MONTHS[r.cycle] ?? 12), 0);
  if (!rows.length || visits < 0 || months <= 0) return [];
  let acc = 0;
  let prev = 0;
  return rows.map((r) => {
    acc += BILLING_CYCLE_MONTHS[r.cycle] ?? 12;
    const upto = Math.round((visits * acc) / months);
    const d = upto - prev;
    prev = upto;
    return d;
  });
}
