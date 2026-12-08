import { describe, it, expect } from "vitest";
import { financialYearStartDate, summariseLeadReceipts } from "@/lib/lead-billing-summary";

const now = new Date("2026-12-08T10:00:00+05:30");
const empty = { bookingPayments: [], statementPayments: [], contractPayments: [], fromDate: null, now };

describe("summariseLeadReceipts", () => {
  it("counts a payment on a proposal statement when there is no contract", () => {
    const s = summariseLeadReceipts({
      ...empty,
      statementPayments: [{ amount: "11800", payment_date: "2026-11-03", source: "proposal" }],
    });
    expect(s.total_revenue).toBe(11800);
    expect(s.transaction_count).toBe(1);
    expect(s.by_source).toEqual({ bookings: 0, contracts: 0, proposals: 11800 });
  });

  it("adds bookings, statement payments and contract-level payments by source", () => {
    const s = summariseLeadReceipts({
      ...empty,
      bookingPayments: [{ id: "b1", amount: 500, created_at: "2026-10-01T09:00:00Z" }],
      statementPayments: [
        { amount: 1000, payment_date: "2026-11-01", source: "contract" },
        { amount: 200.5, payment_date: "2026-11-02", source: "proposal" },
      ],
      contractPayments: [{ amount: 300, payment_date: "2026-12-01" }],
    });
    expect(s.total_revenue).toBe(2000.5);
    expect(s.transaction_count).toBe(4);
    expect(s.by_source).toEqual({ bookings: 500, contracts: 1300, proposals: 200.5 });
    expect(s.monthly).toEqual([
      { month: "2026-10", amount: 500 },
      { month: "2026-11", amount: 1200.5 },
      { month: "2026-12", amount: 300 },
    ]);
  });

  it("does not count a booking payment again from its copy on a statement", () => {
    const s = summariseLeadReceipts({
      ...empty,
      bookingPayments: [{ id: "b1", amount: 500, created_at: "2026-11-01T09:00:00Z" }],
      statementPayments: [
        { amount: 500, payment_date: "2026-11-01", payment_reference: "booking_payment:b1", source: "contract" },
      ],
    });
    expect(s.total_revenue).toBe(500);
    expect(s.transaction_count).toBe(1);
  });

  it("starts the financial-year graph in April", () => {
    const s = summariseLeadReceipts({ ...empty, fromDate: "2026-04-01" });
    expect(s.monthly[0].month).toBe("2026-04");
    expect(s.monthly).toHaveLength(9);
    expect(s.transaction_count).toBe(0);
  });
});

describe("financialYearStartDate", () => {
  it("turns over at midnight IST on 1 April", () => {
    expect(financialYearStartDate(new Date("2026-03-31T23:59:00+05:30"))).toBe("2025-04-01");
    expect(financialYearStartDate(new Date("2026-04-01T00:01:00+05:30"))).toBe("2026-04-01");
  });
});
