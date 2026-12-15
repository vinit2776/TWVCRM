import { describe, expect, it } from "vitest";
import {
  materialRequestNextStep, type MaterialRequestFacts, type MrPoFacts,
} from "@/lib/click-confidence/material-request-next-step";

const NOW = new Date("2026-12-15T10:00:00Z");
const base: MaterialRequestFacts = {
  status: "submitted",
  amount: 12000,
  approvalLimit: 20000,
  createdAt: "2026-12-14T10:00:00Z",
  approvedAt: null,
  pos: [],
};
const po = (over: Partial<MrPoFacts> = {}): MrPoFacts => ({
  id: "po1", poNumber: "PO-0187", status: "pending", isService: false,
  createdAt: "2026-12-10T10:00:00Z", orderedAt: null, deliveredAt: null, delivered: false, bills: [], ...over,
});
const approvedMr = (pos: MrPoFacts[], status = "po_created"): MaterialRequestFacts =>
  ({ ...base, status, approvedAt: "2026-12-09T10:00:00Z", pos });
const current = (n: NonNullable<ReturnType<typeof materialRequestNextStep>>) =>
  n.steps.find((s) => s.status === "current")?.label.replace("\n", " ");

describe("materialRequestNextStep", () => {
  it("draft waits on the requester and is never late", () => {
    const n = materialRequestNextStep({ ...base, status: "draft", createdAt: "2026-11-01T00:00:00Z" }, NOW)!;
    expect(n.actor).toBe("requester");
    expect(current(n)).toBe("Submitted");
    expect(n.late).toBe(false);
  });

  it("submitted under the limit: admin or manager; late after 2 days", () => {
    const n = materialRequestNextStep(base, NOW)!;
    expect(n.actor).toBe("approver");
    expect(current(n)).toBe("Approved");
    expect(n.late).toBe(false);
    expect(materialRequestNextStep({ ...base, submittedAt: "2026-12-12T09:00:00Z" }, NOW)!.late).toBe(true);
  });

  it("submitted above the limit names the admin only", () => {
    const n = materialRequestNextStep({ ...base, amount: 26500 }, NOW)!;
    expect(n.actor).toBe("admin");
    expect(n.waitingOn).toMatch(/only an admin can approve/);
  });

  it("approved with no PO: Procurement creates it; late after 3 days", () => {
    const n = materialRequestNextStep({ ...base, status: "approved", approvedAt: "2026-12-11T09:00:00Z", pos: [] }, NOW)!;
    expect(n.actor).toBe("procurement");
    expect(current(n)).toBe("PO made");
    expect(n.late).toBe(true);
  });

  it("PO not yet ordered: mark as ordered, linked to the PO", () => {
    const n = materialRequestNextStep(approvedMr([po()]), NOW)!;
    expect(current(n)).toBe("Ordered");
    expect(n.action?.href).toBe("/procurement/orders/po1");
  });

  it("ordered, not delivered: waits on the vendor; late 7 days after ordering", () => {
    const f = approvedMr([po({ status: "ordered", orderedAt: "2026-12-06T09:00:00Z" })]);
    const n = materialRequestNextStep(f, NOW)!;
    expect(n.actor).toBe("vendor");
    expect(current(n)).toBe("Delivered");
    expect(n.late).toBe(true);
    expect(n.ageText).toBe("Waiting 9 days on The vendor");
  });

  it("service POs talk about the visit, not a delivery", () => {
    const n = materialRequestNextStep(approvedMr([po({ status: "ordered", isService: true, orderedAt: "2026-12-14T09:00:00Z" })]), NOW)!;
    expect(n.waitingOn).toMatch(/do the work/);
  });

  it("delivered, no invoice: waits on the vendor's invoice", () => {
    const n = materialRequestNextStep(approvedMr([po({ status: "received", delivered: true, deliveredAt: "2026-12-14T09:00:00Z" })]), NOW)!;
    expect(current(n)).toBe("Invoice in");
    expect(n.late).toBe(false);
  });

  it("bill pending: an admin, linked to the bill", () => {
    const n = materialRequestNextStep(approvedMr([po({ status: "invoice_received", delivered: true,
      bills: [{ id: "b9", billNumber: "PS/2231", approvalStatus: "pending", paymentStatus: "unpaid", totalAmount: 9440, createdAt: "2026-12-14T09:00:00Z" }] })]), NOW)!;
    expect(n.actor).toBe("admin");
    expect(current(n)).toBe("Bill approved");
    expect(n.action?.href).toBe("/procurement/bills/b9");
  });

  it("bill approved, unpaid: Accounts", () => {
    const n = materialRequestNextStep(approvedMr([po({ status: "invoice_approved", delivered: true,
      bills: [{ id: "b9", billNumber: "PS/2231", approvalStatus: "approved", paymentStatus: "unpaid", approvedAt: "2026-12-12T09:00:00Z" }] })]), NOW)!;
    expect(n.actor).toBe("accounts");
    expect(current(n)).toBe("Paid");
    expect(n.stepsLeft).toBe(1);
  });

  it("a rejected bill doesn't count: back to waiting for the invoice", () => {
    const n = materialRequestNextStep(approvedMr([po({ status: "received", delivered: true, deliveredAt: "2026-12-14T09:00:00Z",
      bills: [{ id: "b1", billNumber: "X/1", approvalStatus: "rejected", paymentStatus: "unpaid" }] })]), NOW)!;
    expect(current(n)).toBe("Invoice in");
  });

  it("several bills on one PO: the one still awaiting approval wins over a paid or approved one", () => {
    const n = materialRequestNextStep(approvedMr([po({ status: "invoice_approved", delivered: true, bills: [
      { id: "b1", billNumber: "B/1", approvalStatus: "approved", paymentStatus: "paid" },
      { id: "b2", billNumber: "B/2", approvalStatus: "approved", paymentStatus: "unpaid" },
      { id: "b3", billNumber: "B/3", approvalStatus: "pending", paymentStatus: "unpaid" },
    ] })]), NOW)!;
    expect(n.actor).toBe("admin");
    expect(n.action?.href).toBe("/procurement/bills/b3");
  });

  it("several bills on one PO: one paid, one approved and unpaid is still Accounts, not finished", () => {
    const n = materialRequestNextStep(approvedMr([po({ status: "invoice_approved", delivered: true, bills: [
      { id: "b1", billNumber: "B/1", approvalStatus: "approved", paymentStatus: "paid" },
      { id: "b2", billNumber: "B/2", approvalStatus: "approved", paymentStatus: "unpaid" },
    ] })]), NOW)!;
    expect(n.finished).toBe(false);
    expect(n.actor).toBe("accounts");
    expect(n.action?.href).toBe("/procurement/bills/b2");
  });

  it("several POs: follows the one furthest behind", () => {
    const paid = po({ id: "a", poNumber: "PO-1", status: "invoice_approved", delivered: true,
      bills: [{ id: "b", billNumber: "B/1", approvalStatus: "approved", paymentStatus: "paid" }] });
    const late = po({ id: "c", poNumber: "PO-2", status: "ordered", orderedAt: "2026-12-14T09:00:00Z" });
    const n = materialRequestNextStep(approvedMr([paid, late]), NOW)!;
    expect(n.waitingOn).toMatch(/PO-2 \(2 POs; this one is furthest behind\)/);
  });

  it("all paid is finished; cancelled POs are ignored", () => {
    const paid = po({ status: "invoice_approved", delivered: true, bills: [{ id: "b", billNumber: "VT/0088", approvalStatus: "approved", paymentStatus: "paid" }] });
    const n = materialRequestNextStep(approvedMr([paid, po({ id: "x", status: "cancelled" })]), NOW)!;
    expect(n.finished).toBe(true);
    expect(n.waitingOn).toMatch(/VT\/0088/);
  });

  it("all paid but items left unordered: back to Create PO", () => {
    const paid = po({ status: "invoice_approved", delivered: true, bills: [{ id: "b", billNumber: "B", approvalStatus: "approved", paymentStatus: "paid" }] });
    const n = materialRequestNextStep(approvedMr([paid], "partially_ordered"), NOW)!;
    expect(n.finished).toBe(false);
    expect(n.waitingOn).toMatch(/not ordered yet/);
  });

  it("rejected and cancelled are stopped", () => {
    expect(materialRequestNextStep({ ...base, status: "rejected", rejectionReason: "too dear" }, NOW)!.stopped).toBe(true);
    expect(materialRequestNextStep({ ...base, status: "cancelled" }, NOW)!.stopped).toBe(true);
  });

  it("already paid spend is finished", () => {
    const n = materialRequestNextStep({ ...base, status: "approved", spendPaidOn: "2026-12-01" }, NOW)!;
    expect(n.finished).toBe(true);
  });

  it("task spend without a PO points to the task", () => {
    const n = materialRequestNextStep({ ...base, status: "approved", facilityIssueId: "f1", spendPoRequired: false }, NOW)!;
    expect(n.info).toBe(true);
    expect(n.action?.href).toBe("/facility/issues/f1");
  });

  it("without the PO list, nothing is said past approval", () => {
    expect(materialRequestNextStep({ ...base, status: "po_created", pos: null }, NOW)).toBeNull();
    expect(materialRequestNextStep({ ...base, status: "submitted", pos: null }, NOW)).not.toBeNull();
  });
});
