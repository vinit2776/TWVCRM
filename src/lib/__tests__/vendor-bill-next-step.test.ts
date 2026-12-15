import { describe, expect, it } from "vitest";
import { vendorBillNextStep, type VendorBillFacts } from "@/lib/click-confidence/vendor-bill-next-step";

const NOW = new Date("2026-12-15T10:00:00Z");
const base: VendorBillFacts = {
  billId: "b1",
  approvalStatus: "pending",
  paymentStatus: "unpaid",
  totalPayable: 18880,
  remaining: 18880,
  createdAt: "2026-12-14T10:00:00Z",
  approvedAt: null,
  lastPaymentDate: null,
  confirmationSent: false,
  gstSet: true,
};
const statuses = (n: ReturnType<typeof vendorBillNextStep>) => n.steps.map((s) => s.status);

describe("vendorBillNextStep", () => {
  it("pending: waits on an admin, not 'admin or manager'", () => {
    const n = vendorBillNextStep(base, NOW);
    expect(n.actor).toBe("admin");
    expect(n.waitingOn).toMatch(/Only an admin can approve/);
    expect(statuses(n)).toEqual(["done", "current", "pending", "pending"]);
    expect(n.stepsLeft).toBe(3);
    expect(n.late).toBe(false);
  });

  it("pending approval is late after 3 days", () => {
    expect(vendorBillNextStep({ ...base, createdAt: "2026-12-12T10:00:00Z" }, NOW).late).toBe(false);
    const n = vendorBillNextStep({ ...base, createdAt: "2026-12-11T09:00:00Z" }, NOW);
    expect(n.late).toBe(true);
    expect(n.ageText).toBe("Waiting 4 days on An admin");
  });

  it("undecided claims are named before approval", () => {
    const n = vendorBillNextStep({ ...base, claimsUndecided: true }, NOW);
    expect(n.waitingOn).toMatch(/claims/);
  });

  it("approved and unpaid: Accounts, with the Acc Payables link; late after 7 days", () => {
    const f = { ...base, approvalStatus: "approved", approvedAt: "2026-12-10T10:00:00Z" };
    const n = vendorBillNextStep(f, NOW);
    expect(n.actor).toBe("accounts");
    expect(n.action?.href).toBe("/accounting/vendor-payments/b1");
    expect(statuses(n)).toEqual(["done", "done", "current", "pending"]);
    expect(n.late).toBe(false);
    expect(vendorBillNextStep({ ...f, approvedAt: "2026-12-07T09:00:00Z" }, NOW).late).toBe(true);
  });

  it("partly paid names the remaining amount", () => {
    const n = vendorBillNextStep({ ...base, approvalStatus: "approved", approvedAt: "2026-12-14T10:00:00Z", paymentStatus: "partially_paid", remaining: 5000 }, NOW);
    expect(n.waitingOn).toMatch(/remaining ₹5,000 of ₹18,880/);
  });

  it("GST not set blocks payment and says so", () => {
    const n = vendorBillNextStep({ ...base, approvalStatus: "approved", approvedAt: "2026-12-14T10:00:00Z", gstSet: false }, NOW);
    expect(n.waitingOn).toMatch(/GST/);
    expect(n.action).toBeUndefined();
  });

  it("on hold waits on an admin to release it", () => {
    const n = vendorBillNextStep({ ...base, approvalStatus: "approved", approvedAt: "2026-12-14T10:00:00Z", onHold: true, holdReason: "Wrong bank details" }, NOW);
    expect(n.actor).toBe("admin");
    expect(n.waitingOn).toMatch(/on hold \(Wrong bank details\)/);
  });

  it("paid without confirmation: Accounts sends it; late after 2 days", () => {
    const f = { ...base, approvalStatus: "approved", paymentStatus: "paid", remaining: 0, lastPaymentDate: "2026-12-14" };
    const n = vendorBillNextStep(f, NOW);
    expect(statuses(n)).toEqual(["done", "done", "done", "current"]);
    expect(n.stepsLeft).toBe(1);
    expect(n.late).toBe(false);
    expect(vendorBillNextStep({ ...f, lastPaymentDate: "2026-12-11" }, NOW).late).toBe(true);
  });

  it("paid and confirmed is finished", () => {
    const n = vendorBillNextStep({ ...base, approvalStatus: "approved", paymentStatus: "paid", remaining: 0, confirmationSent: true }, NOW);
    expect(n.finished).toBe(true);
    expect(n.stepsLeft).toBe(0);
  });

  it("rejected for a replacement says who restarts it", () => {
    const n = vendorBillNextStep({ ...base, approvalStatus: "rejected", rejectionOutcome: "replacement", hasPo: true, rejectionReason: "wrong GSTIN" }, NOW);
    expect(n.stopped).toBe(true);
    expect(n.finished).toBe(false);
    expect(n.waitingOn).toMatch(/rejected \(wrong GSTIN\).*replacement invoice/);
  });

  it("withdrawn is stopped", () => {
    const n = vendorBillNextStep({ ...base, approvalStatus: "withdrawn", withdrawnAt: "2026-12-10T10:00:00Z" }, NOW);
    expect(n.stopped).toBe(true);
    expect(n.waitingOn).toMatch(/withdrawn on 10 Dec 2026/);
  });
});
