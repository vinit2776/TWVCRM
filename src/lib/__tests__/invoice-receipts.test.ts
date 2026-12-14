import { describe, it, expect } from "vitest";
import { invoicePosition, revenueLocation, revenueStream, rowStatementRank } from "@/lib/invoice-receipts";

describe("invoicePosition", () => {
  it("adds a month's rent and usage invoices, counting TDS as paid", () => {
    expect(
      invoicePosition([
        { status: "finalized", total_amount: 11800, billing_payments: [{ amount: 10800, tds_amount: 1000 }] },
        { status: "exported", total_amount: 590, billing_payments: [] },
      ])
    ).toEqual({ count: 2, billed: 12390, paid: 11800, balance: 590 });
  });

  it("ignores draft and voided invoices", () => {
    expect(
      invoicePosition([
        { status: "draft", total_amount: 100 },
        { status: "voided", total_amount: 100 },
      ])
    ).toEqual({ count: 0, billed: 0, paid: 0, balance: 0 });
  });

  it("settles on whole rupees and never offsets one bill with another's excess", () => {
    expect(
      invoicePosition([
        { status: "finalized", total_amount: 100.4, billing_payments: [{ amount: 100 }] },
        { status: "finalized", total_amount: 100, billing_payments: [{ amount: 150 }] },
        { status: "finalized", total_amount: 100 },
      ]).balance
    ).toBe(100);
  });
});

describe("rowStatementRank", () => {
  it("shows an owing invoice before a paid one or a draft, and never a voided one", () => {
    const rank = (status: string, payment_status?: string) => rowStatementRank({ status, payment_status });
    expect(rank("finalized", "unpaid")).toBeGreaterThan(rank("finalized", "paid"));
    expect(rank("exported", "paid")).toBeGreaterThan(rank("draft"));
    expect(rank("voided")).toBe(0);
    expect(rank("discarded")).toBe(0);
  });
});

describe("revenueStream", () => {
  it("puts contract, proposal and contract-attached invoices under contracts", () => {
    expect(revenueStream({ contract_id: "c" })).toBe("contracts");
    expect(revenueStream({ proposal_id: "p" })).toBe("contracts");
    expect(revenueStream({ invoice: { contract_id: "c" } })).toBe("contracts");
  });

  it("puts ad-hoc and case invoices under other invoices", () => {
    expect(revenueStream({ invoice: { contract_id: null } })).toBe("other_invoices");
    expect(revenueStream({})).toBe("other_invoices");
  });

  it("leaves out booking PI copies and security deposits", () => {
    expect(revenueStream({ created_via: "booking_pi" })).toBeNull();
    expect(revenueStream({ invoice: { attribution_purpose: "security_deposit" } })).toBeNull();
  });

  it("takes the location from whoever owns the statement", () => {
    expect(revenueLocation({ contract: { location_id: null, lead: { location_id: "a" } } })).toBe("a");
    expect(revenueLocation({ case: { location_id: "b" } })).toBe("b");
    expect(revenueLocation({})).toBeNull();
  });
});
