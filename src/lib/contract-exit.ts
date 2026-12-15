/**
 * Pure rules for the contract exit workflow. No I/O so they can be unit-tested.
 */

export const EXIT_CHARGE_TYPES = ["breakage", "painting", "carpet_repair", "furniture_repair", "missing_item", "extra_use", "other"] as const;
export type ExitChargeType = (typeof EXIT_CHARGE_TYPES)[number];

export const EXIT_CHARGE_TYPE_LABELS: Record<ExitChargeType, string> = {
  breakage: "Breakage",
  painting: "Painting",
  carpet_repair: "Carpet repair",
  furniture_repair: "Furniture repair",
  missing_item: "Missing item",
  extra_use: "Extra use",
  other: "Other",
};

/** Who may start an exit, record notice and edit its dates. */
export const EXIT_START_ROLES = ["admin", "manager", "sales_rep"] as const;
/** Who walks the space and lists the claims (step 3). */
export const EXIT_CHARGE_ROLES = ["admin", "manager", "floor_manager"] as const;
/** Who gives sales clearance (step 2). */
export const EXIT_SALES_CLEAR_ROLES = ["admin", "manager", "sales_rep"] as const;
/** Who verifies and approves the claim amounts (step 4); never whoever listed them. */
export const EXIT_CLAIMS_APPROVE_ROLES = ["admin", "manager"] as const;
/** Who records that the customer was told and raises the damages invoice (step 5). */
export const EXIT_ACCOUNTS_ROLES = ["admin", "accounts"] as const;

/** Claims can't change once submitted to the manager, until the manager sends them back. */
export function claimsLockedReason(exit: { claims_submitted_at?: string | null }): string | null {
  return exit.claims_submitted_at
    ? "The claims have been submitted to the manager. Ask them to send them back to make a change."
    : null;
}

/**
 * A manager may approve claims only if they neither submitted them nor added or
 * changed any of them, so every amount is seen by a second person.
 */
export function mayApproveClaims(
  userId: string,
  exit: { claims_submitted_by?: string | null },
  charges: Array<{ added_by: string | null; updated_by?: string | null }>,
): boolean {
  if (exit.claims_submitted_by === userId) return false;
  return !charges.some((c) => c.added_by === userId || c.updated_by === userId);
}
/** Who may complete (terminate) an exit or cancel one. Sales owns the customer, so they can close it out. */
export const EXIT_COMPLETE_ROLES = ["admin", "manager", "sales_rep"] as const;

/**
 * How an exit can be opened on a contract in this status. "notice": the contract
 * is still running, so the exit records dates and is completed later.
 * "release": it has already ended (terminated, or expired by the nightly job,
 * which removes access and frees the seats), so the exit opens as completed
 * and only settles the charges and the deposit.
 */
export function exitStartKind(status: string): "notice" | "release" | null {
  if (["active", "renewal_in_progress"].includes(status)) return "notice";
  return ["terminated", "expired"].includes(status) ? "release" : null;
}

/** Statuses in which a customer's other contract still needs the pooled deposit. */
export const CUSTOMER_LIVE_CONTRACT_STATUSES = ["active", "renewal_in_progress", "draft", "sent", "viewed", "accepted"] as const;

/**
 * Whether the CRM should open an exit by itself when a contract ends without one
 * (terminated directly, or expired by the nightly job). Only when there is deposit
 * left to return and the customer has nothing else running that keeps it pooled.
 */
export function shouldOpenExitOnEnd(f: { hasLiveExit: boolean; otherLiveContracts: number; depositAvailable: number }): boolean {
  return !f.hasLiveExit && f.otherLiveContracts === 0 && f.depositAvailable > 0;
}

const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 5.5 * 3_600_000;

/** Calendar date (YYYY-MM-DD) of an instant as seen in IST. */
export function istDateOf(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** An exit is early when the last day is before the contract's own end date. */
export function isEarlyExit(lastDay: string, contractEndDate: string | null): boolean {
  return !!contractEndDate && lastDay < contractEndDate.slice(0, 10);
}

/** Whole days between two YYYY-MM-DD dates (to - from). */
export function daysBetween(from: string, to: string): number {
  return Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / DAY_MS);
}

export interface ExitDatesCheck { ok: true }
export interface ExitDatesError { ok: false; error: string }

export function validateExitDates(noticeOn: string, lastDay: string): ExitDatesCheck | ExitDatesError {
  const ymd = /^\d{4}-\d{2}-\d{2}$/;
  if (!ymd.test(noticeOn) || !ymd.test(lastDay)) return { ok: false, error: "Enter valid dates." };
  if (lastDay < noticeOn) return { ok: false, error: "The last day can't be before the notice date." };
  return { ok: true };
}

/** The last day has arrived (in IST): the exit can be completed. */
export function canCompleteOn(lastDay: string, now: Date): boolean {
  return istDateOf(now) >= lastDay;
}

export interface SettlementInput {
  depositAvailable: number;
  charges: number;
  unpaidInvoices: number;
  unbilledUsage: number;
}

export interface Settlement extends SettlementInput {
  /** Total the customer owes TWV against the deposit. */
  totalDeductions: number;
  /** Positive: refund due to the customer. */
  refund: number;
  /** Positive: the customer owes this much after the deposit is used up. */
  customerOwes: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function computeSettlement(i: SettlementInput): Settlement {
  const totalDeductions = round2(i.charges + i.unpaidInvoices + i.unbilledUsage);
  const net = round2(i.depositAvailable - totalDeductions);
  return {
    ...i,
    totalDeductions,
    refund: net > 0 ? net : 0,
    customerOwes: net < 0 ? round2(-net) : 0,
  };
}

/** Contracts whose deposit requirement still holds money back: running, or ended but not yet exited. */
export const DEPOSIT_HOLDING_STATUSES = ["active", "renewal_in_progress", "expired"] as const;

/**
 * The deposit an exit may release: the customer's pool, less what their other
 * contracts still require. It does not matter which contract the money was
 * first recorded on, so renewals, top-ups and pooled deposits are included.
 */
export function releasableDeposit(poolAvailable: number, requiredByOthers: number): number {
  return Math.max(0, round2(poolAvailable - requiredByOthers));
}

export interface DamageInvoiceLines {
  items: Array<{ description: string; quantity: number; unit_price: number; total: number }>;
  subtotal: number;
  taxAmount: number;
  /** Whole rupees, as every ad-hoc invoice (see adhocInvoiceTotal). */
  total: number;
}

/**
 * The GST invoice for an exit's approved claims: one line per claim the manager
 * kept (waived ones left out), at the approved amount, with GST on top.
 */
export function buildDamageInvoice(
  charges: Array<{ charge_type: string; description: string; amount: number; approved_amount?: number | null }>,
  gstPercent: number,
): DamageInvoiceLines {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const items = charges
    .map((c) => ({ c, amount: r2(Number(c.approved_amount ?? c.amount)) }))
    .filter(({ amount }) => amount > 0)
    .map(({ c, amount }) => ({
      description: `${EXIT_CHARGE_TYPE_LABELS[c.charge_type as ExitChargeType] ?? "Other"}: ${c.description}`,
      quantity: 1,
      unit_price: amount,
      total: amount,
    }));
  const subtotal = r2(items.reduce((n, i) => n + i.total, 0));
  const taxAmount = r2(subtotal * gstPercent / 100);
  return { items, subtotal, taxAmount, total: Math.round(subtotal + taxAmount) };
}
