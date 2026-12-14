import { describe, it, expect } from "vitest";
import { clearanceBlockers, computeClearance, maskAccount, senderMayNotApprove, validateBankDetails } from "../exit-settlement";

describe("computeClearance", () => {
  it("refunds the deposit left after charges", () => {
    expect(computeClearance(100000, 16700)).toEqual({ outcome: "refund", retained: 16700, refund: 83300, owed: 0 });
  });
  it("retains the whole deposit and records what is owed when charges exceed it", () => {
    expect(computeClearance(30000, 26000 + 14160)).toEqual({ outcome: "owed", retained: 30000, refund: 0, owed: 10160 });
  });
  it("owes everything when no deposit is held", () => {
    expect(computeClearance(0, 5000)).toEqual({ outcome: "owed", retained: 0, refund: 0, owed: 5000 });
  });
  it("is nil when there is nothing either way", () => {
    expect(computeClearance(0, 0)).toEqual({ outcome: "nil", retained: 0, refund: 0, owed: 0 });
    expect(computeClearance(5000, 5000)).toEqual({ outcome: "nil", retained: 5000, refund: 0, owed: 0 });
  });
  it("never produces a negative amount and avoids float drift", () => {
    const c = computeClearance(100, 0.3);
    expect(c.refund).toBe(99.7);
    expect(computeClearance(-5, 10).owed).toBe(10);
  });
});

describe("clearanceBlockers", () => {
  const ok = { exitStatus: "completed", inspectionDone: true, unpaidInvoices: 0, unbilledUsage: 0, hasLiveSettlement: false };
  it("allows a completed, inspected, clean exit", () => {
    expect(clearanceBlockers(ok)).toEqual([]);
  });
  it("lists every reason", () => {
    const r = clearanceBlockers({ exitStatus: "in_notice", inspectionDone: false, unpaidInvoices: 100, unbilledUsage: 50, hasLiveSettlement: true });
    expect(r).toHaveLength(5);
  });
});

describe("validateBankDetails", () => {
  it("accepts a plain account and IFSC", () => {
    expect(validateBankDetails({ bank_account_name: "Acme", bank_account_number: "123456789012", bank_ifsc: "hdfc0001234" })).toBeNull();
  });
  it("rejects bad input", () => {
    expect(validateBankDetails({ bank_account_name: "", bank_account_number: "1234567", bank_ifsc: "HDFC0001234" })).toMatch(/name/);
    expect(validateBankDetails({ bank_account_name: "A", bank_account_number: "12ab", bank_ifsc: "HDFC0001234" })).toMatch(/account number/);
    expect(validateBankDetails({ bank_account_name: "A", bank_account_number: "1234567", bank_ifsc: "XX" })).toMatch(/IFSC/);
  });
  it("masks all but the last four digits", () => {
    expect(maskAccount("123456789012")).toBe("••••9012");
    expect(maskAccount(null)).toBe("");
  });
});

describe("senderMayNotApprove", () => {
  const s = (refund: number, transfer: number) => ({ refund_amount: refund, transfer_amount: transfer, cleared_by: "u1" });
  it("stops the sender approving a refund", () => expect(senderMayNotApprove(s(5000, 0), "u1")).toBe(true));
  it("stops the sender approving a move to another customer", () => expect(senderMayNotApprove(s(0, 5000), "u1")).toBe(true));
  it("lets another admin approve", () => expect(senderMayNotApprove(s(5000, 0), "u2")).toBe(false));
  it("lets the sender approve when nothing leaves (owed / nil)", () => expect(senderMayNotApprove(s(0, 0), "u1")).toBe(false));
  it("reads numeric strings from the database", () =>
    expect(senderMayNotApprove({ refund_amount: "100.00", transfer_amount: "0", cleared_by: "u1" }, "u1")).toBe(true));
});
