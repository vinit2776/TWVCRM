import { describe, it, expect } from "vitest";
import { generateLeaveLicensePdf, mergeLeaveLicenseVariables } from "@/lib/leave-license-generator";
import { carryOverLeaveLicenseVariables } from "@/lib/leave-license-carry-over";
import { KYC_DOCUMENTS } from "@/lib/constants";

const variables = (over: Partial<Parameters<typeof mergeLeaveLicenseVariables>[0]> = {}) =>
  mergeLeaveLicenseVariables({
    agreementNumber: "T-1", agreementDate: "2026-12-07", clientName: "Asha", clientCompanyName: "Asha Traders",
    clientEntityType: "llp", clientAddress: "1 Test Road, Chennai 600001", locationName: "Centre",
    locationAddress: "12 Mount Road, Chennai 600002", purpose: "business_address", rate: 12000,
    tenureMonths: 12, startDate: "2027-01-01", securityDeposit: 0, renewalEscalationPercentage: 5, ...over,
  } as Parameters<typeof mergeLeaveLicenseVariables>[0]);

/** The text jsPDF drew, in order, with line wraps joined. */
function pdfText(v: ReturnType<typeof variables>): string {
  const raw = generateLeaveLicensePdf(v).output();
  return [...raw.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map((m) => m[1].replace(/\\(.)/g, "$1")).join(" ").replace(/\s+/g, " ");
}

describe("renewal escalation wording", () => {
  it("states the agreed figure, and says nothing when switched off", () => {
    expect(pdfText(variables())).toContain("escalation of 5% in License Fees");
    expect(pdfText(variables({ renewalEscalationPercentage: 0 }))).not.toContain("escalation of");
  });

  it("takes the figure from the case on regenerate, not from the previous agreement", () => {
    const next = carryOverLeaveLicenseVariables(variables({ renewalEscalationPercentage: 5 }), { renewal_escalation_percentage: 0 });
    expect(next.renewal_escalation_percentage).toBe(5);
  });
});

describe("required documents", () => {
  it("prints the list for the entity type only", () => {
    const text = pdfText(variables({ clientEntityType: "llp" }));
    expect(text).toContain("LLP PAN Card");
    expect(text).not.toContain("Trust Deed");
    expect(KYC_DOCUMENTS.llp).toContain("LLP PAN Card");
  });
});

describe("annexure 1", () => {
  it("opens with the customer name, then the virtual office address", () => {
    const text = pdfText(variables());
    const annexure = text.slice(text.lastIndexOf("ANNEXURE 1"));
    const name = annexure.indexOf("Customer name");
    const address = annexure.indexOf("Virtual office address");
    expect(name).toBeGreaterThan(-1);
    expect(address).toBeGreaterThan(name);
    expect(annexure).toContain("12 Mount Road");
  });
});
