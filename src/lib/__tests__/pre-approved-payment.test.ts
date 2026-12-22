import { describe, expect, it } from "vitest";
import { batchWhenText, paymentSteps, preApprovedRowClass } from "../procurement/pre-approved-payment";

const bill = { payment_status: "unpaid", payment_batch_date: "2026-12-15", created_at: "2026-12-10" };

describe("paymentSteps", () => {
  it("shows an unpaid bill as with Accounts", () => {
    const steps = paymentSteps(bill);
    expect(steps.map((s) => s.state)).toEqual(["done", "done", "current", "upcoming"]);
    expect(steps[2].detail).toContain("Due");
  });
  it("names a hold", () => {
    expect(paymentSteps({ ...bill, payment_hold_status: "on_hold" })[2].label).toBe("On hold by Accounts");
  });
  it("completes with the reference once paid", () => {
    const steps = paymentSteps({ ...bill, payment_status: "paid", payment_date: "2026-12-15", payment_reference: "UTR123" });
    expect(steps.every((s) => s.state === "done")).toBe(true);
    expect(steps[3].detail).toContain("UTR123");
  });
});

describe("preApprovedRowClass", () => {
  it("marks only pre-approved bills still waiting for payment", () => {
    expect(preApprovedRowClass({ auto_approved: true, approval_status: "approved", payment_status: "unpaid" })).not.toBe("");
    expect(preApprovedRowClass({ auto_approved: true, payment_status: "paid" })).toBe("");
    expect(preApprovedRowClass({ auto_approved: false, payment_status: "unpaid" })).toBe("");
    expect(preApprovedRowClass({ auto_approved: true, approval_status: "withdrawn", payment_status: "unpaid" })).toBe("");
  });
});

describe("batchWhenText", () => {
  it("reads in plain words", () => {
    expect(batchWhenText("immediate")).toBe("Immediately");
    expect(batchWhenText("25th")).toContain("25th");
    expect(batchWhenText(null)).toContain("set on approval");
  });
});
