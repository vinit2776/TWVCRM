import { describe, it, expect } from "vitest";
import { awaitingInvoice, type AwaitingCaseInput } from "@/lib/vo-awaiting-invoice";

const c = (id: string, over: Partial<AwaitingCaseInput> = {}): AwaitingCaseInput => ({
  id, case_number: `C-${id}`, client_name: "Asha", client_company_name: null, status: "active", rate: "12000",
  tenure_months: 12, aggregator_id: "a", bill_to: "aggregator", aggregator: { billing_method: "prepaid", billing_mode: "gst_direct" }, ...over,
});

describe("awaitingInvoice", () => {
  it("leaves out invoiced, closed and renewed-term cases", () => {
    const rows = awaitingInvoice([
      c("1"), c("2"), c("3", { status: "lapsed" }), c("4", { status: "renewed" }),
      c("5", { metadata: { renewal_billing_statement_id: "s" } }),
    ], new Set(["2"]));
    expect(rows.map((r) => r.id)).toEqual(["1"]);
    expect(rows[0]).toMatchObject({ fee: 12000, invoiceType: "gst_direct", billTo: "aggregator", blocked: null });
  });
  it("says why a case can't be invoiced from the list", () => {
    const blocked = awaitingInvoice([c("1", { rate: null }), c("2", { tenure_months: null }), c("3", { bill_to: null })], new Set())
      .map((r) => r.blocked);
    expect(blocked).toEqual(["No fee on the case", "No term on the case", "Choose who is billed on the case"]);
  });
  it("bills a postpaid partner without asking", () => {
    const [row] = awaitingInvoice([c("1", { bill_to: null, aggregator: { billing_method: "postpaid" } })], new Set());
    expect(row).toMatchObject({ billTo: "aggregator", blocked: null });
  });
});
