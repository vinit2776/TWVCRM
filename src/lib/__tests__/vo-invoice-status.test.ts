import { describe, expect, it } from "vitest";
import { deriveVoInvoice, matchesSearch, matchesStatusFilter, totalsFor, type VoInvoiceInput } from "../vo-invoice-status";

const TODAY = "2026-12-10";
const inv = (o: Partial<VoInvoiceInput> = {}): VoInvoiceInput => ({
  total_amount: 1000, voided_at: null, written_off_at: null, due_date: "2026-12-20", delivered: true, payments: [], ...o,
});
const d = (o?: Partial<VoInvoiceInput>) => deriveVoInvoice(inv(o), TODAY);

describe("deriveVoInvoice", () => {
  it("each status", () => {
    expect(d().status).toBe("unpaid");
    expect(d({ delivered: false }).status).toBe("unsent");
    expect(d({ due_date: "2026-12-01" }).status).toBe("overdue");
    expect(d({ payments: [{ amount: 400 }] }).status).toBe("partial");
    expect(d({ payments: [{ amount: 1000 }] }).status).toBe("paid");
    expect(d({ written_off_at: "2026-12-05T00:00:00Z" }).status).toBe("written_off");
    expect(d({ voided_at: "2026-12-05T00:00:00Z" }).status).toBe("cancelled");
    expect(d({ pi_cancelled_at: "2026-12-05T00:00:00Z" }).status).toBe("cancelled");
  });
  it("TDS settles an invoice", () => {
    const s = d({ payments: [{ amount: 900, tds_amount: 100 }] });
    expect(s).toMatchObject({ status: "paid", balance: 0, cash: 900, tds: 100 });
  });
  it("uses the whole-rupee total", () => {
    expect(d({ total_amount: 1000.4, payments: [{ amount: 1000 }] }).status).toBe("paid");
  });
  it("an overdue invoice with money received is overdue and partial", () => {
    const s = d({ due_date: "2026-12-01", payments: [{ amount: 100 }] });
    expect(s).toMatchObject({ status: "overdue", partial: true, overdue: true });
    expect(matchesStatusFilter(s, "partial")).toBe(true);
    expect(matchesStatusFilter(s, "overdue")).toBe(true);
    expect(matchesStatusFilter(s, "paid")).toBe(false);
  });
  it("a write-off leaves no balance", () => {
    expect(d({ written_off_at: "2026-12-05T00:00:00Z", written_off_amount: 700, payments: [{ amount: 300 }] })).toMatchObject({ status: "written_off", balance: 0 });
  });
  it("an unsent invoice with a payment is not unsent", () => {
    expect(d({ delivered: false, payments: [{ amount: 1000 }] }).status).toBe("paid");
  });
});

describe("totalsFor", () => {
  it("cancelled count in nothing; written off leave no outstanding; unsent are not yet owed", () => {
    const t = totalsFor([
      d({ payments: [{ amount: 300, tds_amount: 50 }] }), // outstanding 650
      d({ voided_at: "2026-12-05T00:00:00Z", total_amount: 9999 }),
      d({ written_off_at: "2026-12-05T00:00:00Z", payments: [{ amount: 200 }] }),
      d({ delivered: false }),
    ]);
    expect(t).toEqual({ billed: 3000, received: 500, tds: 50, outstanding: 650 });
  });
});

describe("matchesSearch", () => {
  const f = { statement_number: "TWV-BS-0058", gst_invoice_number: "INV/26/9", case_number: "TWV-CASE-0034", client_name: "Asha Traders", party_name: "Agg One" };
  it("matches any field, case-insensitively", () => {
    for (const q of ["bs-0058", "inv/26", "case-0034", "asha", "agg one", ""]) expect(matchesSearch(f, q)).toBe(true);
    expect(matchesSearch(f, "zzz")).toBe(false);
  });
});
