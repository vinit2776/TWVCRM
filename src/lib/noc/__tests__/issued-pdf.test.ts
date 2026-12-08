import { describe, expect, it } from "vitest";
import { buildNocPdf, type NocPdfInput } from "../pdf";
import { buildNocLetter } from "../rules";
import { buildIssuedEmail } from "../emails";

const letter = buildNocLetter({
  purpose: "roc", companyName: "ANIQA GLITZ PRIVATE LIMITED", address: "Kamala Arcade, Anna Salai, Chennai 600006",
  agreementDate: "2026-08-13", endDate: "2027-08-31", tenureMonths: 12, signatoryName: "Naval Chordia", signatoryDesignation: "Director", issueDate: "2026-11-30",
});
const base: Omit<NocPdfInput, "draft"> = { letter, reference: "TWV-C-0125/NOC-1", nocNumber: "NOC-0007", companyName: "ANIQA GLITZ PRIVATE LIMITED", boldTerms: [] };
const text = (b: Buffer) => b.toString("latin1");

describe("the NOC PDF", () => {
  it("a draft says DRAFT in its content", () => {
    expect(text(buildNocPdf({ ...base, draft: true }))).toContain("DRAFT");
  });

  it("the issued certificate is clean: no draft wording anywhere, and it carries the stamp reference, the code and the date", () => {
    const pdf = text(buildNocPdf({
      ...base, draft: false,
      issued: { stampRef: "SEAL-TEST-0001", verifyCode: "NOC-ABCDEFGHJKMN", verifyUrl: "https://example.test/verify/NOC-ABCDEFGHJKMN", qrDataUrl: null, issuedOnLabel: "30 Nov 2026", validUntilLabel: "31 Aug 2027" },
    }));
    expect(pdf).not.toMatch(/DRAFT/i);
    expect(pdf).toContain("SEAL-TEST-0001");
    expect(pdf).toContain("NOC-ABCDEFGHJKMN");
    expect(pdf).toContain("30.11.2026");
  });
});

describe("one page", () => {
  const pages = (b: Buffer) => (text(b).match(/\/Type \/Page\b(?!s)/g) ?? []).length;
  const long = buildNocLetter({
    purpose: "gst", companyName: "THE VERY LONG REGISTERED NAME OF A COMPANY AND SONS HOLDINGS PRIVATE LIMITED", address: "Old No.669/GF-11, New No.306/GF-11, Block C, Prakash Presidium Annexe, Mahatma Gandhi Road, Nungambakkam, Thousand Lights, Chennai, Tamil Nadu 600034",
    agreementDate: "2026-08-13", endDate: "2027-08-31", tenureMonths: 11, signatoryName: "Naval Chordia", signatoryDesignation: "Director", issueDate: "2026-11-30",
  });
  it("keeps an issued certificate with a long address and name on a single page", () => {
    const pdf = buildNocPdf({ ...base, letter: long, draft: false, issued: { stampRef: "SEAL-TEST-0001", verifyCode: "NOC-ABCDEFGHJKMN", verifyUrl: "https://example.test/verify/NOC-ABCDEFGHJKMN", qrDataUrl: null, issuedOnLabel: "30 Nov 2026", validUntilLabel: "31 Aug 2027" } });
    expect(pages(pdf)).toBe(1);
  });
});

describe("the issued email", () => {
  it("names the certificate and links to the verify page", () => {
    const m = buildIssuedEmail({ customerName: "A <b>", companyName: "X Ltd", purposeLabel: "ROC Registration", centre: "Perungudi", validUntilLabel: "31 Aug 2027", verifyUrl: "https://example.test/verify/NOC-1", reference: "TWV-C-1/NOC-1" });
    expect(m.html).toContain("https://example.test/verify/NOC-1");
    expect(m.html).toContain("A &lt;b&gt;");
    expect(m.subject).toContain("X Ltd");
  });
});
