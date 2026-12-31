import { describe, expect, it } from "vitest";
import { canResendGst, gstResendRequest, gstResendSource, gstResendToRequest } from "@/lib/gst-resend";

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

it("lets admin, manager, accounts and sales reps resend, and nobody else", () => {
  for (const role of ["admin", "manager", "accounts", "sales_rep"]) expect(canResendGst(role)).toBe(true);
  for (const role of ["office_admin", "fms", "it_manager", null]) expect(canResendGst(role)).toBe(false);
});

it("sends each kind through its own route", () => {
  expect(gstResendRequest("s1", "tally", "a@example.com")).toEqual({ url: "/api/billing-statements/s1/resend-gst-invoice", body: {} });
  expect(gstResendRequest("s1", "crm", "a@example.com")).toEqual({ url: "/api/billing-statements/s1/gst-invoice-email", body: { recipients: ["a@example.com"] } });
});

it("sends picked recipients and WhatsApp through the right route", () => {
  expect(gstResendToRequest("s1", "tally", ["a@example.com"], true)).toEqual({ url: "/api/billing-statements/s1/resend-gst-invoice", body: { to: ["a@example.com"], send_via_whatsapp: true } });
  expect(gstResendToRequest("s1", "crm", ["a@example.com"], false)).toEqual({ url: "/api/billing-statements/s1/gst-invoice-email", body: { recipients: ["a@example.com"], send_via_whatsapp: false } });
});
