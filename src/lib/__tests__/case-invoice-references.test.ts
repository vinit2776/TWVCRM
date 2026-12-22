import { describe, it, expect } from "vitest";
import { PDFDocument } from "pdf-lib";
import { referenceProblem, referencesLocked, REFERENCE_LIMITS } from "@/lib/case-invoice-references";

const none = { count: 0, bytes: 0 };
const pdf = async () => { const d = await PDFDocument.create(); d.addPage(); return d.save(); };

describe("referenceProblem", () => {
  it("accepts a readable PDF and images", async () => {
    expect(await referenceProblem(await pdf(), none)).toBeNull();
    expect(await referenceProblem(Uint8Array.from([0xff, 0xd8, 0xff, 1]), none)).toBeNull();
  });
  it("refuses other types and a damaged PDF", async () => {
    expect(await referenceProblem(new TextEncoder().encode("hello"), none)).toContain("Only PDF");
    expect(await referenceProblem(new TextEncoder().encode("%PDF-1.7 broken"), none)).toContain("damaged");
  });
  it("holds the count and total size limits", async () => {
    expect(await referenceProblem(await pdf(), { count: REFERENCE_LIMITS.files, bytes: 0 })).toContain("At most 10");
    expect(await referenceProblem(await pdf(), { count: 1, bytes: REFERENCE_LIMITS.totalBytes })).toContain("10 MB");
  });
});

describe("referencesLocked", () => {
  const s = { proforma_sent_at: null, gst_invoice_sent_at: null, voided_at: null };
  it("locks once a live invoice has gone out, and unlocks again when it is voided", () => {
    expect(referencesLocked([s])).toBe(false);
    expect(referencesLocked([{ ...s, proforma_sent_at: "x" }])).toBe(true);
    expect(referencesLocked([{ ...s, gst_invoice_sent_at: "x" }])).toBe(true);
    expect(referencesLocked([{ ...s, proforma_sent_at: "x", voided_at: "y" }, s])).toBe(false);
  });
});
