import { describe, expect, it } from "vitest";
import { dueState, recordBillHref, sortRecurringRows } from "../procurement/recurring-due";

const now = new Date("2026-12-09T05:00:00Z");

describe("dueState", () => {
  it("monthly: received when billed this month, due after", () => {
    expect(dueState({ lastInvoiceDate: "2026-12-02", billingCycle: "monthly", now })).toBe("received");
    expect(dueState({ lastInvoiceDate: "2026-11-28", billingCycle: "monthly", now })).toBe("due");
  });
  it("never billed is due", () => {
    expect(dueState({ lastInvoiceDate: null, billingCycle: "monthly", now })).toBe("due");
  });
  it("quarterly stays received for the whole quarter window", () => {
    expect(dueState({ lastInvoiceDate: "2026-10-10", billingCycle: "quarterly", now })).toBe("received");
    expect(dueState({ lastInvoiceDate: "2026-09-10", billingCycle: "quarterly", now })).toBe("due");
  });
  it("treats an unknown cycle as monthly", () => {
    expect(dueState({ lastInvoiceDate: "2026-11-05", billingCycle: undefined, now })).toBe("due");
  });
  it("uses India time at a month boundary", () => {
    const lateUtc = new Date("2026-11-30T20:00:00Z");
    expect(dueState({ lastInvoiceDate: "2026-12-01", billingCycle: "monthly", now: lateUtc })).toBe("received");
  });
});

describe("sortRecurringRows", () => {
  it("lists due accounts first", () => {
    const rows = [
      { state: "received" as const, vendor_name: "Airtel", account_label: "A" },
      { state: "due" as const, vendor_name: "Jio", account_label: "B" },
    ];
    expect(sortRecurringRows(rows).map((r) => r.vendor_name)).toEqual(["Jio", "Airtel"]);
  });
});

describe("recordBillHref", () => {
  it("opens the new bill form with vendor and account", () => {
    expect(recordBillHref({ vendor_id: "v1", account_id: "a1" })).toBe("/procurement/bills/new?vendor_id=v1&account_id=a1");
  });
});
