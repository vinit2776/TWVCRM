import { describe, expect, it } from "vitest";
import { canResendGst, gstResendRequest, gstResendSource } from "@/lib/gst-resend";

const base = { gst_invoice_number: "SD/1", gst_invoice_path: null as string | null, voided_at: null as string | null, hasTallyUpload: false };

describe("gstResendSource", () => {
  it("uses the Tally upload, even when an older CRM PDF exists", () => {
    expect(gstResendSource({ ...base, hasTallyUpload: true })).toBe("tally");
    expect(gstResendSource({ ...base, gst_invoice_path: "old.pdf", hasTallyUpload: true })).toBe("tally");
  });

  it("falls back to the CRM PDF, and offers nothing without a file", () => {
    expect(gstResendSource({ ...base, gst_invoice_path: "old.pdf" })).toBe("crm");
    expect(gstResendSource(base)).toBeNull();
  });

  it("never offers a cancelled invoice or a bill with no number", () => {
    expect(gstResendSource({ ...base, hasTallyUpload: true, voided_at: "2026-12-30" })).toBeNull();
    expect(gstResendSource({ ...base, hasTallyUpload: true, gst_invoice_number: null })).toBeNull();
  });
});

it("shows the button only to roles the route accepts", () => {
  expect(canResendGst("tally", "accounts")).toBe(true);
  expect(canResendGst("tally", "manager")).toBe(false);
  expect(canResendGst("tally", "sales_rep")).toBe(false);
  expect(canResendGst("crm", "sales_rep")).toBe(true);
  expect(canResendGst("crm", "fms")).toBe(false);
  expect(canResendGst(null, "admin")).toBe(false);
});

it("sends each kind through its own route", () => {
  expect(gstResendRequest("s1", "tally", "a@example.com")).toEqual({ url: "/api/billing-statements/s1/resend-gst-invoice", body: {} });
  expect(gstResendRequest("s1", "crm", "a@example.com")).toEqual({ url: "/api/billing-statements/s1/gst-invoice-email", body: { recipients: ["a@example.com"] } });
});
