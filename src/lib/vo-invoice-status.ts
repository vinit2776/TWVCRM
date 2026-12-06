/**
 * Status, totals and filtering for the "All VO invoices" view. Pure module.
 *
 * Status is derived, never stored, and uses the single definition of paid in
 * settlement.ts (cash plus TDS against the whole-rupee total). Cancelled
 * invoices are shown but never counted; written-off ones are shown but are not
 * outstanding; an invoice that never reached the customer is "unsent" and is
 * not yet owed.
 */
import { balanceDue, settlementAmount, totalPaid } from "@/lib/settlement";

export const VO_INVOICE_STATUSES = ["unsent", "unpaid", "partial", "overdue", "paid", "written_off", "cancelled"] as const;
export type VoInvoiceStatus = (typeof VO_INVOICE_STATUSES)[number];

export interface VoInvoiceInput {
  total_amount: number | string | null;
  voided_at: string | null;
  cancellation_requested_at?: string | null;
  pi_cancelled_at?: string | null;
  written_off_at: string | null;
  /** What was written off; it leaves the balance, like a credit. */
  written_off_amount?: number | string | null;
  due_date: string | null; // YYYY-MM-DD
  /** Reached the customer (sent/emailed/Tally-delivered stamp). */
  delivered: boolean;
  payments: { amount: number | string | null; tds_amount?: number | string | null }[];
}

export interface VoInvoiceState {
  status: VoInvoiceStatus;
  /** Whole-rupee amount the invoice settles against. */
  billed: number;
  /** Cash received. */
  cash: number;
  tds: number;
  balance: number;
  /** Some money has been received, whatever the main status says. */
  partial: boolean;
  overdue: boolean;
}

export function deriveVoInvoice(inv: VoInvoiceInput, today: string): VoInvoiceState {
  const billed = settlementAmount(inv.total_amount);
  const cash = inv.payments.reduce((s, p) => s + Number(p.amount || 0), 0);
  const tds = inv.payments.reduce((s, p) => s + Number(p.tds_amount || 0), 0);
  const writtenOff = inv.written_off_at ? Number(inv.written_off_amount || 0) : 0;
  const balance = Math.max(0, balanceDue(inv.total_amount, totalPaid(inv.payments)) - writtenOff);
  const partial = balance > 0 && cash + tds > 0;
  const overdue = balance > 0 && !!inv.due_date && inv.due_date < today;

  let status: VoInvoiceStatus;
  if (inv.voided_at || inv.cancellation_requested_at || inv.pi_cancelled_at) status = "cancelled";
  else if (inv.written_off_at) status = "written_off";
  else if (balance <= 0) status = "paid";
  else if (!inv.delivered) status = "unsent";
  else if (overdue) status = "overdue";
  else if (partial) status = "partial";
  else status = "unpaid";
  return { status, billed, cash, tds, balance, partial, overdue };
}

/** The "partial" filter also matches an overdue invoice with money received. */
export function matchesStatusFilter(state: VoInvoiceState, filter: VoInvoiceStatus | null): boolean {
  if (!filter) return true;
  if (filter === "partial") return state.partial && state.status !== "cancelled" && state.status !== "written_off";
  return state.status === filter;
}

export interface VoInvoiceTotals {
  billed: number;
  received: number;
  tds: number;
  outstanding: number;
}

/**
 * Cancelled invoices count in nothing. Written-off invoices count as billed
 * and received but leave no outstanding balance. Unsent invoices are not yet
 * owed, so they add to billed only.
 */
export function totalsFor(states: readonly VoInvoiceState[]): VoInvoiceTotals {
  const t: VoInvoiceTotals = { billed: 0, received: 0, tds: 0, outstanding: 0 };
  for (const s of states) {
    if (s.status === "cancelled") continue;
    t.billed += s.billed;
    t.received += s.cash;
    t.tds += s.tds;
    if (s.status !== "written_off" && s.status !== "unsent") t.outstanding += s.balance;
  }
  return t;
}

/** Case-insensitive match on invoice number, case number or customer. */
export function matchesSearch(
  fields: { statement_number: string | null; gst_invoice_number: string | null; case_number: string | null; client_name: string | null; party_name: string | null },
  query: string
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [fields.statement_number, fields.gst_invoice_number, fields.case_number, fields.client_name, fields.party_name].some(
    (v) => !!v && v.toLowerCase().includes(q)
  );
}
