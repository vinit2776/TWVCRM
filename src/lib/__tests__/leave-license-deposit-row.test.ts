import { describe, it, expect } from "vitest";
import { mergeLeaveLicenseVariables, generateLeaveLicensePdf } from "@/lib/leave-license-generator";

const pdfText = (securityDeposit: number) =>
  generateLeaveLicensePdf(
    mergeLeaveLicenseVariables({
      agreementNumber: "A-1",
      agreementDate: "2026-12-01",
      clientName: "Test Client",
      clientEntityType: "pvt_ltd",
      clientAddress: "1 Test Street",
      locationName: "Test Centre",
      locationAddress: "2 Test Road",
      purpose: "gst_registration",
      rate: 10000,
      tenureMonths: 11,
      startDate: "2026-12-09",
      securityDeposit,
    }),
  ).output();

describe("Leave & License deposit row", () => {
  it("is left out when there is no deposit", () => {
    const text = pdfText(0);
    expect(text).toContain("(License Fee)");
    expect(text).not.toContain("(Security Deposit)");
  });

  it("is printed when a deposit is set", () => {
    expect(pdfText(5000)).toContain("(Security Deposit)");
  });
});
