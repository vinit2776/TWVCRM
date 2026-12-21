import { BILLING_CYCLE_MONTHS, type ServicePoBillingCycle } from "@/lib/constants";
import { cyclesBetween } from "@/lib/procurement/amc-billing";
import { cycleSchedule } from "@/lib/procurement/amc-running";

/**
 * Correcting the payment cycle and visits of an AMC that was set up before the two were split.
 *
 * Only a contract with nothing reported against it can be re-split: a report, a visit report or
 * an invoice belongs to a cycle of the old schedule, and the cycle numbers would move under it.
 * The contract total never changes; the cost per cycle is the total divided by the new count.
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
  openingCycles: number;
  serviceReports: number;
  /** Invoices on the contract that are not withdrawn. */
  bills: number;
  /** Visits already logged with a report file. */
  visitReports: number;
  visitsUsed: number;
  newVisits: number | null;
}

/** Why this contract cannot be corrected here, in words for the person pressing the button; null when it can. */
export function correctionBlocker(f: BlockerFacts): string | null {
  if (f.terminated) return "This contract was terminated, so it cannot be changed.";
  if (f.poStatus !== "ordered") return "Only a contract that is ordered can be corrected.";
  if (f.openingCycles > 0) {
    return "Some cycles of this contract were settled before it was entered here. Correcting a running contract is not available yet.";
  }
  if (f.serviceReports > 0) {
    return "A service report is already filed against this contract's cycles, so its cycles cannot be re-split. Correcting a running contract is not available yet.";
  }
  if (f.visitReports > 0) {
    return "A visit report is already in, and it counts towards a cycle of the current schedule. Correcting a running contract is not available yet.";
  }
  if (f.bills > 0) return "An invoice is already filed against this contract, so its cycles cannot be re-split.";
  if (f.newVisits != null && f.newVisits < f.visitsUsed) {
    return `Visits cannot go below the ${f.visitsUsed} already used.`;
  }
  return null;
}
