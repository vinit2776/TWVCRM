/**
 * What the accounting screens count as billed and paid. Invoice money lives in
 * billing_payments against billing_statements; contract_payments is only the
 * older record taken before a month has a statement, so callers add it on top.
 */

import { isBookingProforma } from "@/lib/aggregator-booking";
import { balanceDue, totalPaid, type SettlementPayment } from "@/lib/settlement";

export interface InvoiceWithPayments {
  status: string;
  total_amount: number | string | null;
  billing_payments?: SettlementPayment[] | null;
}

const round = (n: number) => Math.round(n * 100) / 100;

export const isIssued = (s: { status: string }) => s.status === "finalized" || s.status === "exported";

/**
 * Totals over the issued invoices in a set (one month can carry a rent and a
 * usage invoice). `paid` is the settlement credit: cash plus customer TDS.
 * `balance` is summed per invoice, so one overpaid bill never hides another.
 */
export function invoicePosition(statements: InvoiceWithPayments[]) {
  const issued = statements.filter(isIssued);
  let billed = 0;
  let paid = 0;
  let balance = 0;
  for (const s of issued) {
    const received = totalPaid(s.billing_payments);
    billed += Number(s.total_amount || 0);
    paid += received;
    balance += balanceDue(s.total_amount, received);
  }
  return { count: issued.length, billed: round(billed), paid: round(paid), balance: round(balance) };
}

/**
 * Which of a month's statements a contract row shows (highest wins): an issued
 * one still owing, so it can be paid from the row, then a settled one, then a
 * draft. Voided and discarded ones (0) are never shown.
 */
export function rowStatementRank(s: { status: string; payment_status?: string | null }): number {
  if (isIssued(s)) return s.payment_status === "paid" ? 2 : 3;
  return s.status === "draft" ? 1 : 0;
}

export interface RevenueStatement {
  created_via?: string | null;
  contract_id?: string | null;
  proposal_id?: string | null;
  contract?: { location_id?: string | null; lead?: { location_id?: string | null } | null } | null;
  proposal?: { location_id?: string | null } | null;
  invoice?: {
    contract_id?: string | null;
    attribution_purpose?: string | null;
    lead?: { location_id?: string | null } | null;
  } | null;
  case?: { location_id?: string | null } | null;
  lead?: { location_id?: string | null } | null;
}

/**
 * Which Revenue Pulse stream a statement payment belongs to; null means it is
 * not revenue here: a booking PI only copies the booking's own payment, and a
 * security deposit is held, not earned.
 */
export function revenueStream(s: RevenueStatement | null): "contracts" | "other_invoices" | null {
  if (isBookingProforma(s?.created_via)) return null;
  if (s?.invoice?.attribution_purpose === "security_deposit") return null;
  return s?.contract_id || s?.proposal_id || s?.invoice?.contract_id ? "contracts" : "other_invoices";
}

export function revenueLocation(s: RevenueStatement | null): string | null {
  return (
    s?.contract?.location_id ??
    s?.contract?.lead?.location_id ??
    s?.proposal?.location_id ??
    s?.case?.location_id ??
    s?.invoice?.lead?.location_id ??
    s?.lead?.location_id ??
    null
  );
}
