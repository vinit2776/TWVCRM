import { BILLING_CYCLE_MONTHS, type ServicePoBillingCycle } from "@/lib/constants";
import { cyclesBetween } from "@/lib/procurement/amc-billing";
import { cycleSchedule, type CyclePeriod } from "@/lib/procurement/amc-running";

/**
 * The one place a contract's cycles come from.
 *
 * A contract normally has a single payment cycle. A running contract can change it part-way: the
 * first `cycle_split_after` cycles keep `previous_billing_cycle` and `previous_unit_cost_per_cycle`,
 * and every cycle after them follows `billing_cycle` and `unit_cost_per_cycle`. Cycle numbers run
 * across the whole contract, so a report filed against cycle 2 stays cycle 2.
 */

export interface SchedulePo {
  amc_start_date?: string | null;
  service_start_date?: string | null;
  amc_end_date?: string | null;
  billing_cycle?: string | null;
  unit_cost_per_cycle?: number | string | null;
  cycle_split_after?: number | null;
  previous_billing_cycle?: string | null;
  previous_unit_cost_per_cycle?: number | string | null;
}

export interface ScheduleCycle extends CyclePeriod {
  cycle: ServicePoBillingCycle;
  /** What the vendor invoices for this cycle, before GST; null when the contract has no cost. */
  amount: number | null;
}

const num = (v: number | string | null | undefined) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export function isSplit(po: SchedulePo): boolean {
  return !!po.cycle_split_after && !!po.previous_billing_cycle;
}

export function poSchedule(po: SchedulePo): ScheduleCycle[] {
  const start = po.amc_start_date ?? po.service_start_date ?? null;
  const end = po.amc_end_date ?? null;
  if (!start || !end || !po.billing_cycle) return [];
  const cycle = po.billing_cycle as ServicePoBillingCycle;
  const cost = num(po.unit_cost_per_cycle);

  if (!isSplit(po)) {
    return cycleSchedule(start, end, cycle).map((c) => ({ ...c, cycle, amount: cost }));
  }
  const prev = po.previous_billing_cycle as ServicePoBillingCycle;
  const k = po.cycle_split_after as number;
  const kept = cycleSchedule(start, end, prev, k + 1);
  const head = kept.slice(0, k).map((c) => ({ ...c, cycle: prev, amount: num(po.previous_unit_cost_per_cycle) }));
  const from = kept[k]?.from;
  if (!from) return head;
  const tail = cycleSchedule(from, end, cycle).map((c) => ({ ...c, n: c.n + k, cycle, amount: cost }));
  return [...head, ...tail];
}

/** Total cycles in the contract, counting any settled before it was entered here. */
export function totalCycles(po: SchedulePo): number {
  const s = poSchedule(po);
  return s.length;
}

/** The contract total before GST, however it is split. */
export function fullContractValue(po: SchedulePo): number | null {
  const s = poSchedule(po);
  if (!s.length || s.some((c) => c.amount == null)) return null;
  return Math.round(s.reduce((sum, c) => sum + (c.amount as number) * 100, 0)) / 100;
}

export interface PlanRow {
  n: number;
  from: string;
  to: string;
  amount: number;
  cycle: ServicePoBillingCycle;
  kept: boolean;
}

export type RunningPlan =
  | { ok: true; keep: number; newCount: number; newCost: number; keptCost: number; keptCycle: ServicePoBillingCycle; rows: PlanRow[]; total: number }
  | { ok: false; error: string };

const money = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/**
 * Where the contract's cycles stand if its payment cycle is changed to `cycle` after the first
 * `keep` cycles. The first `keep` cycles stay as the contract has them now (old cycle, old cost);
 * the rest of the contract is split into whole `cycle`s, and the contract total is unchanged.
 */
export function planRunningCorrection(po: SchedulePo, a: { cycle: ServicePoBillingCycle; keep: number }): RunningPlan {
  const current = poSchedule(po);
  const total = fullContractValue(po);
  if (!current.length || total == null || total <= 0) return { ok: false, error: "This contract has no dates or cost to split." };
  const start = po.amc_start_date ?? po.service_start_date ?? "";
  const end = po.amc_end_date ?? "";
  const split = isSplit(po);
  const keptCycle = (split ? po.previous_billing_cycle : po.billing_cycle) as ServicePoBillingCycle;
  const keptCost = (split ? num(po.previous_unit_cost_per_cycle) : num(po.unit_cost_per_cycle)) as number;
  const maxKeep = split ? (po.cycle_split_after as number) : current.length - 1;
  if (!Number.isInteger(a.keep) || a.keep < 0 || a.keep > maxKeep) {
    return { ok: false, error: "That start point is not available for this contract." };
  }
  if (a.keep === 0) return { ok: false, error: "Use the whole-contract correction for a contract with nothing filed." };

  const keptRows = cycleSchedule(start, end, keptCycle, a.keep + 1);
  const from = keptRows[a.keep]?.from;
  if (!from) return { ok: false, error: "That start point is past the end of the contract." };

  const months = BILLING_CYCLE_MONTHS[a.cycle] ?? 12;
  const count = cyclesBetween(from, end, a.cycle);
  const remainingMonths = cyclesBetween(from, end, "monthly");
  if (!count || !remainingMonths) return { ok: false, error: "The contract dates do not make a whole cycle." };
  if (remainingMonths % months !== 0) {
    return { ok: false, error: `${remainingMonths} months are left from that point, which do not split into whole ${a.cycle.replace("_", "-")} cycles.` };
  }
  const keptPaise = Math.round(keptCost * 100) * a.keep;
  const remainingPaise = Math.round(total * 100) - keptPaise;
  if (remainingPaise <= 0) return { ok: false, error: "Nothing is left of the contract to split." };
  if (remainingPaise % count !== 0) {
    return { ok: false, error: `${money(remainingPaise / 100)} does not split evenly into ${count} cycles to the paisa. Pick another payment cycle.` };
  }
  const newCost = remainingPaise / count / 100;
  const rows: PlanRow[] = [
    ...keptRows.slice(0, a.keep).map((c) => ({ n: c.n, from: c.from, to: c.to, amount: keptCost, cycle: keptCycle, kept: true })),
    ...cycleSchedule(from, end, a.cycle).map((c) => ({ n: c.n + a.keep, from: c.from, to: c.to, amount: newCost, cycle: a.cycle, kept: false })),
  ];
  return { ok: true, keep: a.keep, newCount: count, newCost, keptCost, keptCycle, rows, total };
}

/**
 * The most any one cycle can be invoiced for. A changed contract has two per-cycle costs, and the
 * invoice cap must not reject a genuine invoice for the cycles that kept the earlier cost.
 */
export function maxCycleCost(po: Pick<SchedulePo, "unit_cost_per_cycle" | "previous_unit_cost_per_cycle">): number {
  return Math.max(num(po.unit_cost_per_cycle) ?? 0, num(po.previous_unit_cost_per_cycle) ?? 0);
}
