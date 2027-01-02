import { describe, it, expect } from "vitest";
import { approveRefusal, canApproveInvoiceCancel, canCancelInvoice, classifyForCancel } from "@/lib/invoice-cancel";

const base = {
  status: "finalized",
  payment_status: "unpaid",
  gst_invoice_number: null,
};

describe("canCancelInvoice", () => {
  it("allows admin and manager only", () => {
    expect(canCancelInvoice("admin")).toBe(true);
    expect(canCancelInvoice("manager")).toBe(true);
    expect(canCancelInvoice("accounts")).toBe(false);
    expect(canCancelInvoice("sales_rep")).toBe(false);
    expect(canCancelInvoice(null)).toBe(false);
  });
});

describe("classifyForCancel", () => {
  it("treats a sent CRM proforma as cancellable", () => {
    expect(classifyForCancel(base).kind).toBe("pi");
    expect(classifyForCancel({ ...base, payment_status: "partially_paid" }).kind).toBe("pi");
  });
  it("refuses drafts, voided, settled", () => {
    expect(classifyForCancel({ ...base, status: "draft" }).kind).toBe("unavailable");
    expect(classifyForCancel({ ...base, voided_at: "2026-10-01" }).kind).toBe("unavailable");
    expect(classifyForCancel({ ...base, payment_status: "paid" }).kind).toBe("unavailable");
  });
  it("sends a Tally-issued GST invoice down the credit-note route", () => {
    const gst = { ...base, gst_invoice_number: "SDIPL-REG/1", tally_invoice_number: "SDIPL-REG/1", issuance_channel: "tally" };
    expect(classifyForCancel(gst).kind).toBe("gst");
    expect(classifyForCancel({ ...gst, cancellation_requested_at: "2026-10-30" }).kind).toBe("unavailable");
  });
  it("refuses GST that is not yet recorded in Tally", () => {
    expect(classifyForCancel({ ...base, gst_invoice_number: "SDIPL-REG/1" }).kind).toBe("unavailable");
    expect(classifyForCancel({ ...base, issuance_channel: "tally" }).kind).toBe("unavailable");
  });
  it("refuses proposal, case and aggregator invoices", () => {
    expect(classifyForCancel({ ...base, proposal_id: "p" }).kind).toBe("unavailable");
    expect(classifyForCancel({ ...base, case_id: "c" }).kind).toBe("unavailable");
  });
});

describe("proforma cancellation approval", () => {
  it("refuses a second request while one is waiting", () => {
    expect(classifyForCancel({ ...base, pi_cancel_requested_at: "2026-12-09" }).kind).toBe("unavailable");
  });
  it("lets only a different admin approve", () => {
    expect(canApproveInvoiceCancel("admin", "u2", "u1")).toBe(true);
    expect(canApproveInvoiceCancel("admin", "u1", "u1")).toBe(false);
    expect(canApproveInvoiceCancel("manager", "u2", "u1")).toBe(false);
    expect(canApproveInvoiceCancel("admin", null, "u1")).toBe(false);
  });
  it("explains each refusal", () => {
    expect(approveRefusal("manager", "u2", "u1")).toMatch(/admin/);
    expect(approveRefusal("admin", "u1", "u1")).toMatch(/another admin/);
    expect(approveRefusal("admin", "u2", "u1")).toBeNull();
  });
});
