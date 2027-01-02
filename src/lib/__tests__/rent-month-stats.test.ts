import { describe, it, expect } from "vitest";
import { rentMonthStats, type MonthStatStatement } from "../unbilled-queue";

const stmt = (contract_id: string, over: Partial<MonthStatStatement> = {}): MonthStatStatement => ({
  contract_id, statement_type: "rent", status: "finalized",
  period_start: "2027-01-01", period_end: "2027-01-31", prepaid_month: 1, prepaid_year: 2027,
  proforma_sent_at: "2027-01-02T00:00:00Z", gst_invoice_sent_at: null, gst_invoice_number: null,
  handoff_state: null, finalized_at: null, ...over,
});
const gap = (contractId: string) => ({ contractId, gapMonth: "2027-01-01" });

describe("rentMonthStats", () => {
  it("splits a month into sent and unsent contracts", () => {
    const stats = rentMonthStats(
      [stmt("a"), stmt("a"), stmt("b", { status: "draft", proforma_sent_at: null })],
      [gap("c"), gap("d")],
    );
    expect(stats["2027-01-01"]).toEqual({ total: 4, sent: 1, unsent: 3 });
  });

  it("ignores discarded statements and gaps from before CRM billing", () => {
    const stats = rentMonthStats(
      [stmt("a", { status: "discarded", proforma_sent_at: null })],
      [gap("c"), { contractId: "e", gapMonth: "2026-03-01", beforeCrmBilling: true }],
    );
    expect(stats).toEqual({ "2027-01-01": { total: 1, sent: 0, unsent: 1 } });
  });
});
