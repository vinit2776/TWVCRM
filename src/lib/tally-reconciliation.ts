/**
 * Read-only reconciliation of the CRM against the Tally voucher mirror
 * (tally_voucher_snapshots, filled by the bridge). Pure functions: nothing
 * here reads or writes any table, so the rules are unit-testable.
 *
 * Matching is recomputed from invoice numbers on every run rather than
 * trusting the stored matched_statement_id, so a fixed bridge or a late
 * number fixes the view without a backfill.
 */

export type ReconFindingKind =
  | "invoice_missing_in_tally"
  | "invoice_amount_mismatch"
  | "payment_missing_in_tally"
  | "payment_amount_mismatch"
  | "paid_without_tally_invoice"
  | "tally_only_invoice"
  | "tally_only_receipt";

export type ReconSeverity = "high" | "medium" | "low";

export interface ReconStatement {
  id: string;
  statement_number: string | null;
  customer: string | null;
  total_amount: number;
  payment_status: string | null;
  /** The Tally voucher number the CRM holds for this statement, if any. */
  invoice_number: string | null;
  /** Date the invoice was issued/sent (ISO date); null if unknown. */
  invoice_date: string | null;
}

export interface ReconPayment {
  billing_statement_id: string;
  amount: number;
  tds_amount: number | null;
  payment_date: string;
}

export interface ReconVoucher {
  voucher_master_id: string;
  voucher_kind: "sales" | "receipt" | "credit_note";
  invoice_number: string | null;
  party_name: string | null;
  voucher_date: string | null;
  voucher_amount: number | null;
  against_voucher: string | null;
  custom_fields: Record<string, unknown> | null;
}

export interface ReconFinding {
  kind: ReconFindingKind;
  severity: ReconSeverity;
  statement_id: string | null;
  statement_number: string | null;
  customer: string | null;
  invoice_number: string | null;
  crm_amount: number | null;
  tally_amount: number | null;
  date: string | null;
  detail: string;
}

export interface ReconResult {
  findings: ReconFinding[];
  summary: {
    statements_checked: number;
    invoices_matched: number;
    payments_matched: number;
    /** Statements with a Tally number whose date predates the synced window. */
    outside_window: number;
    findings: number;
  };
}

/** Amounts are rupees to the paisa; anything under half a paisa is equal. */
const EPS = 0.005;
/** Receipts may differ from CRM payments by rounding / bank charges. */
const PAYMENT_TOLERANCE = 1;

const money = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Bridge v1.4.0 sometimes stored a raw XML fragment instead of the invoice
 * number. Recover the number from its <NAME> tag; drop anything else that
 * still looks like markup so it never reaches the screen.
 */
export function cleanRef(raw: string | null | undefined): string {
  const r = (raw ?? "").trim();
  if (!r.includes("<")) return r;
  return r.match(/<NAME>\s*([^<]+?)\s*<\/NAME>/i)?.[1] ?? "";
}

/** Test/demo customers are not real business and are never judged. */
export function isTestCustomer(name: string | null): boolean {
  return !!name && /\b(test|testing|demo|dummy|acme corp)\b/i.test(name);
}

/** All invoice numbers a receipt clears (first + any extras from the bridge). */
export function receiptRefs(v: Pick<ReconVoucher, "against_voucher" | "custom_fields">): string[] {
  const extra = v.custom_fields?.against_vouchers;
  const refs = [v.against_voucher, ...(typeof extra === "string" ? extra.split("|") : [])]
    .map(cleanRef)
    .filter(Boolean);
  return [...new Set(refs)];
}

export function reconcile(args: {
  statements: ReconStatement[];
  payments: ReconPayment[];
  vouchers: ReconVoucher[];
  /** Every invoice number any CRM statement holds, incl. void/old ones. */
  knownNumbers: Set<string>;
  /** First day (ISO) the voucher mirror covers. Older items are not judged. */
  windowStart: string;
}): ReconResult {
  const { statements, payments, vouchers, knownNumbers, windowStart } = args;
  const findings: ReconFinding[] = [];

  const salesByNumber = new Map<string, ReconVoucher>();
  for (const v of vouchers) {
    if (v.voucher_kind === "sales" && v.invoice_number) salesByNumber.set(v.invoice_number, v);
  }
  const receiptsByRef = new Map<string, ReconVoucher[]>();
  const receipts = vouchers.filter((v) => v.voucher_kind === "receipt");
  for (const r of receipts) {
    for (const ref of receiptRefs(r)) {
      const list = receiptsByRef.get(ref) ?? [];
      list.push(r);
      receiptsByRef.set(ref, list);
    }
  }
  const paymentsByStatement = new Map<string, ReconPayment[]>();
  for (const p of payments) {
    const list = paymentsByStatement.get(p.billing_statement_id) ?? [];
    list.push(p);
    paymentsByStatement.set(p.billing_statement_id, list);
  }

  let invoicesMatched = 0;
  let paymentsMatched = 0;
  let outsideWindow = 0;

  for (const s of statements) {
    if (isTestCustomer(s.customer)) continue;
    const base = {
      statement_id: s.id,
      statement_number: s.statement_number,
      customer: s.customer,
      invoice_number: s.invoice_number,
    };
    const paid = money((paymentsByStatement.get(s.id) ?? []).reduce((t, p) => t + p.amount, 0));
    const tds = money((paymentsByStatement.get(s.id) ?? []).reduce((t, p) => t + (p.tds_amount ?? 0), 0));
    const lastPayDate = (paymentsByStatement.get(s.id) ?? []).map((p) => p.payment_date).sort().pop() ?? null;

    // ── Payment received but no Tally invoice number held yet ──
    if (!s.invoice_number) {
      if (paid > 0 && lastPayDate && lastPayDate >= windowStart) {
        findings.push({
          ...base, kind: "paid_without_tally_invoice", severity: "medium",
          crm_amount: paid, tally_amount: null, date: lastPayDate,
          detail: `Payment of ${fmt(paid)} recorded but no Tally invoice number is held for this statement.`,
        });
      }
      continue;
    }

    // ── Invoice: is it in Tally, for the same total? ──
    const sale = salesByNumber.get(s.invoice_number);
    // An invoice with no date at all can't be placed in the window (old or
    // draft data), so it is not judged rather than reported as missing.
    const inWindow = !!s.invoice_date && s.invoice_date >= windowStart;
    if (sale) {
      if (sale.voucher_amount != null && Math.abs(sale.voucher_amount - s.total_amount) > EPS) {
        findings.push({
          ...base, kind: "invoice_amount_mismatch", severity: "high",
          crm_amount: s.total_amount, tally_amount: sale.voucher_amount, date: s.invoice_date,
          detail: `CRM total ${fmt(s.total_amount)} vs Tally ${fmt(sale.voucher_amount)}.`,
        });
      } else {
        invoicesMatched++;
      }
    } else if (inWindow) {
      findings.push({
        ...base, kind: "invoice_missing_in_tally", severity: "high",
        crm_amount: s.total_amount, tally_amount: null, date: s.invoice_date,
        detail: `CRM holds invoice ${s.invoice_number} but no such sales voucher is in Tally.`,
      });
    } else {
      outsideWindow++;
    }

    // ── Payment: is there a receipt in Tally against this invoice? ──
    if (paid <= 0 || !lastPayDate) continue;
    const matched = receiptsByRef.get(s.invoice_number) ?? [];
    if (matched.length === 0) {
      if (lastPayDate >= windowStart) {
        findings.push({
          ...base, kind: "payment_missing_in_tally", severity: "high",
          crm_amount: paid, tally_amount: null, date: lastPayDate,
          detail: `Payment of ${fmt(paid)} is recorded in the CRM but no Tally receipt clears ${s.invoice_number}.`,
        });
      } else {
        outsideWindow++;
      }
      continue;
    }
    // A receipt that clears several invoices can't be split per invoice, so
    // only receipts that clear this invoice alone are summed for the amount check.
    if (matched.some((r) => receiptRefs(r).length > 1)) { paymentsMatched++; continue; }
    const received = money(matched.reduce((t, r) => t + (r.voucher_amount ?? 0), 0));
    const ok = Math.abs(received - paid) <= PAYMENT_TOLERANCE || Math.abs(received - (paid + tds)) <= PAYMENT_TOLERANCE;
    if (ok) {
      paymentsMatched++;
    } else {
      findings.push({
        ...base, kind: "payment_amount_mismatch", severity: "medium",
        crm_amount: paid, tally_amount: received, date: lastPayDate,
        detail: `CRM payments total ${fmt(paid)}${tds > 0 ? ` (+ TDS ${fmt(tds)})` : ""} vs Tally receipts ${fmt(received)}.`,
      });
    }
  }

  // ── In Tally but not in the CRM ──
  for (const v of vouchers) {
    if (!v.voucher_date || v.voucher_date < windowStart) continue;
    if (v.voucher_kind === "sales" && v.invoice_number && !knownNumbers.has(v.invoice_number)) {
      findings.push({
        kind: "tally_only_invoice", severity: "medium",
        statement_id: null, statement_number: null, customer: v.party_name,
        invoice_number: v.invoice_number, crm_amount: null, tally_amount: v.voucher_amount,
        date: v.voucher_date,
        detail: "Sales voucher exists in Tally but no CRM statement carries this number.",
      });
    }
    if (v.voucher_kind === "receipt") {
      const refs = receiptRefs(v);
      if (refs.length === 0 || !refs.some((r) => knownNumbers.has(r))) {
        findings.push({
          kind: "tally_only_receipt", severity: "low",
          statement_id: null, statement_number: null, customer: v.party_name,
          invoice_number: refs[0] ?? null, crm_amount: null, tally_amount: v.voucher_amount,
          date: v.voucher_date,
          detail: refs.length === 0
            ? "Receipt in Tally is not against any invoice (on-account, deposit or advance)."
            : `Receipt in Tally clears ${refs.join(", ")}, which no CRM statement carries.`,
        });
      }
    }
  }

  const order: Record<ReconSeverity, number> = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity] || (b.date ?? "").localeCompare(a.date ?? ""));

  return {
    findings,
    summary: {
      statements_checked: statements.filter((s) => !isTestCustomer(s.customer)).length,
      invoices_matched: invoicesMatched,
      payments_matched: paymentsMatched,
      outside_window: outsideWindow,
      findings: findings.length,
    },
  };
}

/** First day of the previous calendar month for `now` (the bridge's window start), ISO date. */
export function snapshotWindowStart(now: Date): string {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const d = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - 1, 1));
  return d.toISOString().slice(0, 10);
}
