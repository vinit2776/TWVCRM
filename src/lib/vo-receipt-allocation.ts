/**
 * Lump-sum receipt allocation. One bank receipt from an aggregator (or a
 * customer with several cases) settles several open invoices, oldest first.
 *
 * Money is handled in paise integers. Balances follow src/lib/settlement.ts:
 * the whole-rupee invoice total minus cash received plus TDS deducted.
 * Pure module: safe on server and client.
 */
import { settlementAmount } from "@/lib/settlement";

export interface OpenStatement {
  id: string;
  statement_number: string | null;
  due_date: string | null; // YYYY-MM-DD
  total_amount: number | string | null;
  /** Cash plus TDS already credited (as totalPaid()). */
  paid_to_date: number;
}

export interface Allocation {
  statement_id: string;
  /** Cash applied, in rupees. */
  amount: number;
  tds_amount: number;
  tds_section?: string | null;
}

const paise = (rupees: number) => Math.round(rupees * 100);
const rupees = (p: number) => p / 100;

/** Rupees still owed on a statement, in paise, never negative. */
export function balancePaise(s: OpenStatement): number {
  return Math.max(0, paise(settlementAmount(s.total_amount)) - paise(s.paid_to_date));
}

/** Oldest due date first, no due date last, then statement number. */
export function sortOldestFirst<T extends Pick<OpenStatement, "due_date" | "statement_number">>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => {
    if (a.due_date !== b.due_date) {
      if (!a.due_date) return 1;
      if (!b.due_date) return -1;
      return a.due_date < b.due_date ? -1 : 1;
    }
    return (a.statement_number ?? "").localeCompare(b.statement_number ?? "");
  });
}

export interface AllocationResult {
  allocations: Allocation[];
  /** Received cash no open invoice could take (an overpayment): refused by validation. */
  unallocated: number;
}

/**
 * Apply the cash received to open invoices oldest first. `tdsByStatement` is
 * TDS the customer deducted on a given invoice; it reduces what cash that
 * invoice needs, and an invoice with TDS but no cash left to give it is skipped.
 */
export function allocateOldestFirst(
  open: readonly OpenStatement[],
  amountReceived: number,
  tdsByStatement: Readonly<Record<string, { amount: number; section?: string | null }>> = {}
): AllocationResult {
  let left = paise(amountReceived);
  const allocations: Allocation[] = [];
  for (const s of sortOldestFirst(open)) {
    if (left <= 0) break;
    const tds = paise(tdsByStatement[s.id]?.amount ?? 0);
    const cap = balancePaise(s) - tds;
    if (cap <= 0) continue;
    const cash = Math.min(left, cap);
    allocations.push({
      statement_id: s.id,
      amount: rupees(cash),
      tds_amount: rupees(tds),
      tds_section: tdsByStatement[s.id]?.section ?? null,
    });
    left -= cash;
  }
  return { allocations, unallocated: rupees(left) };
}

/**
 * Check an allocation (possibly hand-edited) before it is sent. Mirrors the
 * database function, which rechecks everything under row locks.
 */
export function validateAllocations(
  open: readonly OpenStatement[],
  allocations: readonly Allocation[],
  amountReceived: number
): string[] {
  const errors: string[] = [];
  const byId = new Map(open.map((s) => [s.id, s]));
  const seen = new Set<string>();
  let cash = 0;
  for (const a of allocations) {
    const s = byId.get(a.statement_id);
    if (!s) {
      errors.push("An invoice in the allocation is not open for this party");
      continue;
    }
    if (seen.has(a.statement_id)) errors.push(`${s.statement_number ?? s.id} appears twice`);
    seen.add(a.statement_id);
    const label = s.statement_number ?? s.id;
    if (a.amount <= 0) errors.push(`${label}: enter the cash received for this invoice, or remove it`);
    if (a.tds_amount < 0) errors.push(`${label}: TDS cannot be negative`);
    if (a.tds_amount > 0 && a.amount <= 0) errors.push(`${label}: TDS needs cash received on the same invoice`);
    if (paise(a.amount) + paise(a.tds_amount) > balancePaise(s) + 100) {
      errors.push(`${label}: more than the balance due`);
    }
    cash += paise(a.amount);
  }
  if (cash !== paise(amountReceived)) {
    errors.push("The cash allocated to invoices must equal the amount received");
  }
  return errors;
}
