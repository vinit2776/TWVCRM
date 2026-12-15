/**
 * Statement of account for a customer: a running ledger of what we billed
 * (PIs and GST invoices) and what they paid, over one or two Indian financial
 * years. Pure module — the loader and the PDF live in
 * statement-of-account-server.ts.
 *
 * Only documents the customer actually received count: voided, discarded,
 * draft and held-back statements are left out, so the balance matches what
 * they have seen.
 */

import { paymentCredit, settlementAmount } from "@/lib/settlement";

export interface SoaRange {
  /** Inclusive, YYYY-MM-DD. */
  from: string;
  to: string;
  label: string;
}

/** Statement states that never reached the customer (or were pulled back). */
const EXCLUDED_STATUSES = ["draft", "voided", "discarded"];

export interface SoaStatementInput {
  id: string;
  status: string;
  statement_number: string;
  gst_invoice_number: string | null;
  total_amount: number | string | null;
  voided_at: string | null;
  proforma_sent_at: string | null;
  emailed_at: string | null;
  finalized_at: string | null;
  created_at: string;
  period_start: string | null;
  period_end: string | null;
  statement_type: string | null;
  /** Set when the invoice reached the customer through Tally. */
  tally_delivered_at?: string | null;
  /** A written-off invoice is not owed any more: the amount shows as a credit. */
  written_off_at?: string | null;
  written_off_amount?: number | string | null;
  /** What the charge belongs to, ready to print: "Contract TWV-C-0039", "Booking BK-0012", … */
  reference?: string | null;
  /** What was charged, one entry per line of the invoice. */
  charges?: string[];
  /**
   * Known to have reached the customer by some route other than the stamps
   * above. Set for an ad-hoc invoice's receivables copy once the invoice
   * itself reads sent: emailing or "Mark as Sent" changes the invoice, not the
   * copy, so the copy never carries a stamp of its own.
   */
  delivered?: boolean;
}

interface LineItemSection { type?: string; label?: string; items?: Record<string, unknown>[] }
interface UsageChargeRow { description: string | null; is_waived?: boolean | null }

/**
 * The wording of each line on the invoice, taken from the same stored
 * sections the PI/GST PDF is printed from (ad-hoc charges come from the live
 * usage rows, as there). Empty when the statement predates line items.
 */
export function chargeDescriptions(
  sections: LineItemSection[] | null | undefined,
  usageCharges: UsageChargeRow[] | null | undefined,
): string[] {
  const out: string[] = [];
  for (const sec of sections || []) {
    if (sec.type === "ad_hoc_charges") continue;
    for (const item of sec.items || []) {
      let text = String(item.description || item.booking_number || sec.label || "").trim();
      if (sec.type === "booking_usage" && item.date) {
        text = [item.date, item.space, item.time, item.duration].filter(Boolean).map(String).join(" · ");
      }
      if (text) out.push(text);
    }
  }
  for (const c of usageCharges || []) {
    if (!c.is_waived && c.description?.trim()) out.push(c.description.trim());
  }
  return [...new Set(out)];
}

export interface SoaPaymentInput {
  billing_statement_id: string;
  amount: number | string | null;
  tds_amount: number | string | null;
  payment_date: string;
  payment_mode: string | null;
  payment_reference: string | null;
}

export interface SoaRow {
  date: string;
  /** Document number(s) shown to the customer. */
  document: string;
  particulars: string;
  debit: number;
  credit: number;
  balance: number;
}

export const AGING_BUCKETS = ["0-30 days", "31-60 days", "61-90 days", "Over 90 days"] as const;

export interface SoaOutstanding {
  date: string;
  document: string;
  /** "Pending PI" until a GST invoice exists, then "GST invoice". */
  kind: "Pending PI" | "GST invoice";
  reference: string;
  amount: number;
  paid: number;
  balance: number;
  /** Days since the invoice date, as at `asOf`. */
  days: number;
  bucket: (typeof AGING_BUCKETS)[number];
}

export interface SoaLedger {
  range: SoaRange;
  /** The date aging is measured to: today, or the FY end for a past year. */
  asOf: string;
  outstanding: SoaOutstanding[];
  /** Outstanding balance per AGING_BUCKETS entry. */
  agingTotals: number[];
  opening: number;
  rows: SoaRow[];
  totalDebit: number;
  totalCredit: number;
  closing: number;
}

const istDate = (iso: string): string =>
  new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/** The FY (April–March) containing `today`, as its starting calendar year. */
export function currentFyStartYear(today: Date = new Date()): number {
  const [y, m] = istDate(today.toISOString()).split("-").map(Number);
  return m >= 4 ? y : y - 1;
}

const fyLabel = (startYear: number) =>
  `FY ${startYear}-${String(startYear + 1).slice(-2)}`;

/** One Indian financial year (April–March), named by the calendar year it starts in. */
export function soaRange(startYear: number): SoaRange {
  return { from: `${startYear}-04-01`, to: `${startYear + 1}-03-31`, label: fyLabel(startYear) };
}

/** FYs offered in the picker, newest first, starting with the current one. */
export const SOA_FY_COUNT = 6;
export function soaFyOptions(today: Date = new Date()): SoaRange[] {
  const cur = currentFyStartYear(today);
  return Array.from({ length: SOA_FY_COUNT }, (_, i) => soaRange(cur - i));
}

/**
 * Whether the customer was ever given this statement. Money already received
 * against it counts too: a payment recorded on a statement with no "sent"
 * stamp is still a real bill and dropping it would drop the payment.
 */
export function isCustomerFacing(s: SoaStatementInput, hasPayment = false): boolean {
  if (EXCLUDED_STATUSES.includes(s.status) || s.voided_at) return false;
  return !!(s.delivered || s.proforma_sent_at || s.emailed_at || s.tally_delivered_at || s.gst_invoice_number || hasPayment);
}

/**
 * Ad-hoc invoice states that mean the customer has the invoice. A draft was
 * never sent and a cancelled one was withdrawn.
 */
export const ADHOC_DELIVERED_STATUSES = ["sent", "overdue", "paid"];

export interface SoaAdhocInvoiceInput {
  id: string;
  invoice_number: string;
  title: string | null;
  status: string;
  total_amount: number | string | null;
  created_at: string;
  items: { description?: string | null }[] | null;
}

/**
 * Ledger lines for ad-hoc invoices that have no receivables copy yet. An
 * invoice sent before copies existed (or handed over outside the CRM) still
 * has to be on the customer's statement, or the balance reads lower than what
 * they were billed.
 *
 * Only unpaid ones: every payment is recorded on a receivables copy (the
 * payment step creates one if it is missing), so an invoice with no copy has
 * no payment to set against it. A paid invoice with no copy would show as
 * owed in full.
 */
export function adhocInvoiceStatements(
  invoices: SoaAdhocInvoiceInput[],
  invoiceIdsWithCopy: Set<string>,
): SoaStatementInput[] {
  return invoices
    .filter((inv) => !invoiceIdsWithCopy.has(inv.id) && ["sent", "overdue"].includes(inv.status))
    .map((inv) => ({
      id: `adhoc-invoice:${inv.id}`,
      status: "finalized",
      statement_number: inv.invoice_number,
      gst_invoice_number: null,
      total_amount: inv.total_amount,
      voided_at: null,
      proforma_sent_at: null,
      emailed_at: null,
      finalized_at: inv.created_at,
      created_at: inv.created_at,
      period_start: null,
      period_end: null,
      statement_type: "usage",
      delivered: true,
      reference: inv.title ? `Invoice ${inv.invoice_number} · ${inv.title}` : `Invoice ${inv.invoice_number}`,
      charges: [...new Set((inv.items || []).map((i) => String(i.description || "").trim()).filter(Boolean))],
    }));
}

const statementDate = (s: SoaStatementInput): string =>
  istDate(s.proforma_sent_at || s.finalized_at || s.created_at);

const MAX_CHARGE_LINES = 4;

function describeStatement(s: SoaStatementInput): { document: string; particulars: string } {
  const gst = s.gst_invoice_number;
  const document = gst ? `${gst} (PI ${s.statement_number})` : `PI ${s.statement_number} (proforma)`;
  const head = [s.reference, s.period_start && s.period_end && s.statement_type !== "vo_case"
    ? `${s.period_start} to ${s.period_end}` : null].filter(Boolean).join(" · ");
  const charges = s.charges || [];
  const shown = charges.slice(0, MAX_CHARGE_LINES).map((c) => `- ${c}`);
  if (charges.length > MAX_CHARGE_LINES) shown.push(`- +${charges.length - MAX_CHARGE_LINES} more`);
  const particulars = [head || "Charges", ...shown].join("\n");
  return { document, particulars };
}

export function buildLedger(
  statements: SoaStatementInput[],
  payments: SoaPaymentInput[],
  range: SoaRange,
  today: Date = new Date(),
): SoaLedger {
  const paidIds = new Set(payments.map((p) => p.billing_statement_id));
  const live = statements.filter((s) => isCustomerFacing(s, paidIds.has(s.id)));
  const liveIds = new Set(live.map((s) => s.id));
  const byId = new Map(live.map((s) => [s.id, s]));

  type Entry = { date: string; order: number; row: Omit<SoaRow, "balance"> };
  const entries: Entry[] = [];
  for (const s of live) {
    const { document, particulars } = describeStatement(s);
    entries.push({
      date: statementDate(s), order: 0,
      row: { date: statementDate(s), document, particulars, debit: settlementAmount(s.total_amount), credit: 0 },
    });
  }
  for (const p of payments) {
    if (!liveIds.has(p.billing_statement_id)) continue;
    const s = byId.get(p.billing_statement_id)!;
    const tds = Number(p.tds_amount || 0);
    const mode = (p.payment_mode || "payment").replace(/_/g, " ");
    const ref = p.payment_reference ? ` · ref ${p.payment_reference}` : "";
    const against = s.reference ? `\n${s.reference}` : "";
    const date = p.payment_date.slice(0, 10);
    entries.push({
      date, order: 1,
      row: {
        date,
        document: describeStatement(s).document.split(" (")[0],
        particulars: `Payment received (${mode})${ref}${tds > 0 ? ` incl. TDS Rs. ${tds.toLocaleString("en-IN")}` : ""}${against}`,
        debit: 0, credit: paymentCredit(p),
      },
    });
  }
  // A write-off closes what is left of an invoice: the customer no longer owes
  // it, so it is a credit on the day it was written off.
  const writtenOff = new Map<string, { date: string; amount: number }>();
  for (const s of live) {
    const amount = Number(s.written_off_amount || 0);
    if (!s.written_off_at || amount <= 0) continue;
    const date = istDate(s.written_off_at);
    writtenOff.set(s.id, { date, amount });
    entries.push({
      date, order: 2,
      row: {
        date,
        document: describeStatement(s).document.split(" (")[0],
        particulars: `Written off${s.reference ? `\n${s.reference}` : ""}`,
        debit: 0, credit: amount,
      },
    });
  }
  // Invoice before payment on the same day, so a same-day payment never
  // shows the balance dipping below zero.
  entries.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);

  let opening = 0;
  const inRange: Entry[] = [];
  for (const e of entries) {
    if (e.date < range.from) opening += e.row.debit - e.row.credit;
    else if (e.date <= range.to) inRange.push(e);
  }

  let balance = opening;
  const rows: SoaRow[] = inRange.map((e) => {
    balance += e.row.debit - e.row.credit;
    return { ...e.row, balance };
  });
  const asOf = istDate(today.toISOString()) < range.to ? istDate(today.toISOString()) : range.to;
  const outstanding: SoaOutstanding[] = [];
  const agingTotals = AGING_BUCKETS.map(() => 0);
  for (const st of live) {
    const date = statementDate(st);
    if (date > asOf) continue;
    const amount = settlementAmount(st.total_amount);
    const paid = payments
      .filter((p) => p.billing_statement_id === st.id && p.payment_date.slice(0, 10) <= asOf)
      .reduce((sum, p) => sum + paymentCredit(p), 0);
    const wo = writtenOff.get(st.id);
    const balance = amount - paid - (wo && wo.date <= asOf ? wo.amount : 0);
    if (balance <= 0) continue;
    const days = Math.floor((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400e3);
    const idx = days <= 30 ? 0 : days <= 60 ? 1 : days <= 90 ? 2 : 3;
    agingTotals[idx] += balance;
    outstanding.push({
      date, document: describeStatement(st).document.split(" (")[0],
      kind: st.gst_invoice_number ? "GST invoice" : "Pending PI",
      reference: (st.reference || "").replace(/^(Contract|Booking|Proposal|Invoice) /, ""),
      amount, paid, balance, days, bucket: AGING_BUCKETS[idx],
    });
  }
  outstanding.sort((a, b) => b.days - a.days);

  const totalDebit = rows.reduce((s, r) => s + r.debit, 0);
  const totalCredit = rows.reduce((s, r) => s + r.credit, 0);
  return { range, asOf, outstanding, agingTotals, opening, rows, totalDebit, totalCredit, closing: balance };
}
