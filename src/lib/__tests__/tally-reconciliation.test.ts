import { describe, expect, it } from "vitest";
import { cleanRef, isTestCustomer, reconcile, snapshotWindowStart, type ReconStatement, type ReconVoucher, type ReconPayment } from "../tally-reconciliation";

const W = "2026-11-01";
const st = (o: Partial<ReconStatement> = {}): ReconStatement => ({
  id: "s1", statement_number: "ST-1", customer: "Acme", total_amount: 1180,
  payment_status: "unpaid", invoice_number: "SD/A/26-27/1", invoice_date: "2026-12-01", ...o,
});
const sale = (o: Partial<ReconVoucher> = {}): ReconVoucher => ({
  voucher_master_id: "m1", voucher_kind: "sales", invoice_number: "SD/A/26-27/1", party_name: "Acme",
  voucher_date: "2026-12-01", voucher_amount: 1180, against_voucher: null, custom_fields: null, ...o,
});
const rcpt = (o: Partial<ReconVoucher> = {}): ReconVoucher => ({
  voucher_master_id: "r1", voucher_kind: "receipt", invoice_number: null, party_name: "Acme",
  voucher_date: "2026-12-05", voucher_amount: 1180, against_voucher: "SD/A/26-27/1", custom_fields: null, ...o,
});
const pay = (o: Partial<ReconPayment> = {}): ReconPayment => ({
  billing_statement_id: "s1", amount: 1180, tds_amount: null, payment_date: "2026-12-05", ...o,
});
const run = (a: { statements?: ReconStatement[]; payments?: ReconPayment[]; vouchers?: ReconVoucher[]; known?: string[] }) =>
  reconcile({
    statements: a.statements ?? [st()], payments: a.payments ?? [], vouchers: a.vouchers ?? [],
    knownNumbers: new Set(a.known ?? ["SD/A/26-27/1"]), windowStart: W,
  });
const kinds = (r: ReturnType<typeof run>) => r.findings.map((f) => f.kind);

describe("invoice checks", () => {
  it("matches an invoice present in Tally for the same total", () => {
    const r = run({ vouchers: [sale()] });
    expect(r.findings).toEqual([]);
    expect(r.summary.invoices_matched).toBe(1);
  });
  it("flags an invoice missing in Tally", () => expect(kinds(run({}))).toEqual(["invoice_missing_in_tally"]));
  it("flags a total that differs", () => {
    const r = run({ vouchers: [sale({ voucher_amount: 1000 })] });
    expect(kinds(r)).toEqual(["invoice_amount_mismatch"]);
    expect(r.findings[0].tally_amount).toBe(1000);
  });
  it("does not judge an invoice older than the synced window", () => {
    const r = run({ statements: [st({ invoice_date: "2026-09-01" })] });
    expect(r.findings).toEqual([]);
    expect(r.summary.outside_window).toBe(1);
  });
});

describe("payment checks", () => {
  it("matches a payment with a receipt against the invoice", () => {
    const r = run({ vouchers: [sale(), rcpt()], payments: [pay()] });
    expect(r.findings).toEqual([]);
    expect(r.summary.payments_matched).toBe(1);
  });
  it("flags a payment with no Tally receipt", () =>
    expect(kinds(run({ vouchers: [sale()], payments: [pay()] }))).toEqual(["payment_missing_in_tally"]));
  it("accepts a receipt equal to payment plus TDS", () => {
    const r = run({ vouchers: [sale(), rcpt({ voucher_amount: 1180 })], payments: [pay({ amount: 1062, tds_amount: 118 })] });
    expect(r.findings).toEqual([]);
  });
  it("flags a receipt amount that differs", () =>
    expect(kinds(run({ vouchers: [sale(), rcpt({ voucher_amount: 900 })], payments: [pay()] }))).toEqual(["payment_amount_mismatch"]));
  it("sums several receipts against one invoice", () => {
    const r = run({
      vouchers: [sale(), rcpt({ voucher_master_id: "a", voucher_amount: 600 }), rcpt({ voucher_master_id: "b", voucher_amount: 580 })],
      payments: [pay()],
    });
    expect(r.findings).toEqual([]);
  });
  it("skips the amount check for a receipt that clears several invoices", () => {
    const multi = rcpt({ voucher_amount: 5000, custom_fields: { against_vouchers: "SD/A/26-27/1|SD/A/26-27/2" } });
    const r = run({ vouchers: [sale(), multi], payments: [pay()], known: ["SD/A/26-27/1", "SD/A/26-27/2"] });
    expect(r.findings).toEqual([]);
  });
  it("flags a payment on a statement with no Tally invoice number", () =>
    expect(kinds(run({ statements: [st({ invoice_number: null })], payments: [pay()] }))).toEqual(["paid_without_tally_invoice"]));
});

describe("in Tally only", () => {
  it("flags a sales voucher no CRM statement carries", () => {
    const r = run({ statements: [], vouchers: [sale({ invoice_number: "SD/A/26-27/99" })], known: [] });
    expect(kinds(r)).toEqual(["tally_only_invoice"]);
  });
  it("does not flag a sales voucher matching a known (even void) statement", () =>
    expect(run({ statements: [], vouchers: [sale()], known: ["SD/A/26-27/1"] }).findings).toEqual([]));
  it("flags an on-account receipt as low severity", () => {
    const r = run({ statements: [], vouchers: [rcpt({ against_voucher: null })], known: [] });
    expect(r.findings[0]).toMatchObject({ kind: "tally_only_receipt", severity: "low" });
  });
  it("ignores vouchers dated before the window", () =>
    expect(run({ statements: [], vouchers: [rcpt({ voucher_date: "2026-08-01", against_voucher: null })], known: [] }).findings).toEqual([]));
});

describe("ordering and window", () => {
  it("lists high severity first", () => {
    const r = run({
      statements: [st({ id: "a", invoice_number: null }), st({ id: "b", invoice_number: "SD/A/26-27/2" })],
      payments: [pay({ billing_statement_id: "a" })], known: ["SD/A/26-27/2"],
    });
    expect(r.findings.map((f) => f.severity)).toEqual(["high", "medium"]);
  });
  it("window starts on the first of the previous month (IST)", () => {
    expect(snapshotWindowStart(new Date("2026-12-12T05:00:00Z"))).toBe("2026-11-01");
    expect(snapshotWindowStart(new Date("2027-01-01T20:00:00Z"))).toBe("2026-12-01"); // already 2 Jan IST
  });
});

describe("old-bridge data and test rows", () => {
  const xml = "<YEAREND/> <NAME>SD/A/26-27/1</NAME> <BILLTYPE>Agst Ref</BILLTYPE> <AMOUNT>1180.00</AMOUNT>";
  it("recovers the invoice number from a raw XML fragment", () => expect(cleanRef(xml)).toBe("SD/A/26-27/1"));
  it("drops markup that has no invoice number", () => expect(cleanRef("<A/><B>x</B>")).toBe(""));
  it("leaves a plain number alone", () => expect(cleanRef(" SD/A/26-27/1 ")).toBe("SD/A/26-27/1"));
  it("matches a payment through a receipt that carries the raw XML", () => {
    const r = run({ vouchers: [sale(), rcpt({ against_voucher: xml })], payments: [pay()] });
    expect(r.findings).toEqual([]);
    expect(r.summary.payments_matched).toBe(1);
  });
  it("never puts markup in a finding", () => {
    const r = run({ statements: [], vouchers: [rcpt({ against_voucher: "<A/><B>x</B>" })] });
    expect(JSON.stringify(r.findings)).not.toContain("<");
  });
  it("recognises test customers", () => {
    expect(isTestCustomer("Workvilla TESTING")).toBe(true);
    expect(isTestCustomer("Acme Corp")).toBe(true);
    expect(isTestCustomer("Godrej Finance Limited")).toBe(false);
    expect(isTestCustomer(null)).toBe(false);
  });
  it("skips test customers entirely", () => {
    const r = run({ statements: [st({ customer: "Workvilla TESTING" })] });
    expect(r.findings).toEqual([]);
    expect(r.summary.statements_checked).toBe(0);
  });
  it("does not report an undated invoice as missing", () => {
    const r = run({ statements: [st({ invoice_date: null })] });
    expect(r.findings).toEqual([]);
    expect(r.summary.outside_window).toBe(1);
  });
});
