import { settlementAmount } from "@/lib/settlement";

/**
 * Activating a contract when the first (pro-rata) invoice is a little short.
 *
 * The proposal's first invoice is a statement that can be part-paid. A customer
 * who pays slightly under (a bank charge, a rounding slip) used to block
 * activation outright: only an admin could get past it. Two bands now:
 *
 *  - small:  the balance is within ₹500 or 1% of the invoice, whichever is less.
 *            Any role that can activate may do it, after acknowledging.
 *  - wide:   at least 90% received. Admin or manager only, with a reason.
 *  - blocked: less than that. Collect the payment (or an admin overrides).
 *
 * Either way the balance stays on the statement, so it stays in Receivables and
 * is chased until it is paid. Nothing is written off.
 */

export const PRORATA_SMALL_SHORTFALL_AMOUNT = 500;
export const PRORATA_SMALL_SHORTFALL_PERCENT = 1;
export const PRORATA_WIDE_SHORTFALL_MIN_RECEIVED_PERCENT = 90;
export const PRORATA_SHORTFALL_APPROVER_ROLES = ["admin", "manager"] as const;
export const PRORATA_SHORTFALL_REASON_MIN_LENGTH = 10;

export type ProrataShortfallTier = "complete" | "small" | "wide" | "blocked";

export interface ProrataShortfallState {
  total: number;
  paid: number;
  balance: number;
  /** Share received, 0-100, one decimal, for display only. */
  percent: number;
  tier: ProrataShortfallTier;
  /** Largest balance counted as "small" for this invoice. */
  smallLimit: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function prorataShortfallState(totalRaw: number, paidRaw: number): ProrataShortfallState {
  const total = settlementAmount(totalRaw);
  const paid = Math.max(0, round2(paidRaw));
  const balance = Math.max(0, round2(total - paid));
  const smallLimit = round2(Math.min(PRORATA_SMALL_SHORTFALL_AMOUNT, (total * PRORATA_SMALL_SHORTFALL_PERCENT) / 100));
  let tier: ProrataShortfallTier = "blocked";
  if (total <= 0 || balance <= 0) tier = "complete";
  else if (paid > 0 && balance <= smallLimit) tier = "small";
  // Integer paise so exactly 90.00% counts.
  else if (Math.round(paid * 100) * 100 >= Math.round(total * 100) * PRORATA_WIDE_SHORTFALL_MIN_RECEIVED_PERCENT) tier = "wide";
  return {
    total,
    paid,
    balance,
    percent: total > 0 ? Math.round((paid / total) * 1000) / 10 : 0,
    tier,
    smallLimit,
  };
}

/** Whether this role may accept the given tier. Small needs no special role. */
export function canAcceptProrataShortfall(tier: ProrataShortfallTier, role: string | null | undefined): boolean {
  if (tier === "complete" || tier === "small") return true;
  if (tier === "wide") return (PRORATA_SHORTFALL_APPROVER_ROLES as readonly string[]).includes(role ?? "");
  return false;
}

const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** The wording shown wherever this shortfall is warned about. */
export function prorataShortfallWarning(s: Pick<ProrataShortfallState, "total" | "paid" | "balance" | "percent">): string {
  return `First invoice part-paid: ${inr(s.paid)} of ${inr(s.total)} received (${s.percent}%). The balance of ${inr(s.balance)} stays open in Receivables until it is collected.`;
}
