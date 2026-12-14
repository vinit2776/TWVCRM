import { describe, it, expect } from "vitest";
import { computeCaseInvoice } from "@/lib/case-invoicing";

const base = {
  id: "c1",
  rate: 11000,
  start_date: "2027-01-01",
  case_source: "direct" as const,
  bill_to: null,
  billing_mode: "proforma_first" as const,
  client_gst_number: null,
  client_name: "Test Client",
  client_company_name: null,
  aggregator: null,
};

describe("computeCaseInvoice term", () => {
  it("bills the fee once, never multiplied by the term", () => {
    const p = computeCaseInvoice({ ...base, tenure_months: 22, tenure_extra_days: 0, rate: 21000 });
    expect(p.subtotal).toBe(21000);
    expect(p.periodEnd).toBe("2028-10-31");
  });
  it("covers 11 months 29 days", () => {
    const p = computeCaseInvoice({ ...base, tenure_months: 11, tenure_extra_days: 29 });
    expect(p.periodEnd).toBe("2027-12-29");
  });
  it("refuses a case with no term instead of assuming 12 months", () => {
    expect(() => computeCaseInvoice({ ...base, tenure_months: null })).toThrow(/no term/i);
    expect(() => computeCaseInvoice({ ...base, tenure_months: 0 })).toThrow(/no term/i);
  });
});
