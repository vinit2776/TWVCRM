import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { invoiceGateDecision, NO_INVOICE_NUMBER } from "@/lib/agreement-signing-gate";

const base = { signatureStarted: false, combined: false, liveNumber: "TWV-BS-0091", quotedNumber: "TWV-BS-0091", redraws: false };

describe("invoiceGateDecision", () => {
  it("lets an agreement quoting the live invoice be signed", () => {
    expect(invoiceGateDecision(base)).toBeNull();
  });
  it("refuses a case with no invoice number, even when the PDF will be redrawn", () => {
    expect(invoiceGateDecision({ ...base, liveNumber: null })).toBe(NO_INVOICE_NUMBER);
    expect(invoiceGateDecision({ ...base, liveNumber: null, redraws: true })).toBe(NO_INVOICE_NUMBER);
  });
  it("refuses a voided or replaced number until regenerated", () => {
    expect(invoiceGateDecision({ ...base, quotedNumber: "TWV-BS-0001" })).toContain("Regenerate");
    expect(invoiceGateDecision({ ...base, quotedNumber: null })).toContain("Regenerate");
    expect(invoiceGateDecision({ ...base, quotedNumber: "TWV-BS-0001", redraws: true })).toBeNull();
  });
  it("does not force an agreement prepared before this rule to be redone", () => {
    expect(invoiceGateDecision({ ...base, quotedNumber: undefined })).toBeNull();
  });
  it("leaves out cases on a combined invoice, and anything one side has already signed", () => {
    expect(invoiceGateDecision({ ...base, combined: true, liveNumber: null })).toBeNull();
    expect(invoiceGateDecision({ ...base, signatureStarted: true, quotedNumber: "OLD" })).toBeNull();
  });
});

// Route handlers aren't unit-tested here, so check each signing route asks.
describe("signing routes", () => {
  it.each(["preview-stamp", "stamp-sign-seal", "sign", "manual-sign", "record-hand-stamp"])("%s calls the invoice gate", (route) => {
    const src = readFileSync(join(process.cwd(), "src/app/api/cases/[id]/leave-license", route, "route.ts"), "utf8");
    expect(src).toContain("agreementInvoiceGate(");
  });
});
