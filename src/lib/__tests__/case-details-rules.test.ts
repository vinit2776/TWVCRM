import { describe, it, expect } from "vitest";
import { caseDetailWarnings, type CaseDetails } from "@/lib/case-details-rules";
import { CASE_PEOPLE_RULES, ENTITY_TYPES } from "@/lib/constants";
import { casePeopleSchema, createCaseSchema } from "@/lib/validations";

const llp: CaseDetails = {
  client_entity_type: "llp", purpose: "gst_registration", client_name: "ZZ", client_company_name: "ZZ Traders LLP",
  client_pan_number: "AAAFZ0000Z", client_cin_number: "AAA-0000", client_address: "12 Anna Salai",
  client_city: "Chennai", client_state: "Tamil Nadu", client_pincode: "600006",
  client_email: "a@example.com", client_phone: "9000000000",
};
const two = [
  { full_name: "Arjun", pan: "ABCPM0000Q", is_signatory: true },
  { full_name: "Priya", pan: "ABCPM0001Q" },
];

describe("case detail warnings", () => {
  it("is quiet for a complete case", () => {
    expect(caseDetailWarnings(llp, two)).toEqual([]);
  });

  it("asks for GST only for a branch office, and not for a new customer", () => {
    expect(caseDetailWarnings({ ...llp, purpose: "branch_office" }, two)).toEqual(["Main office GST number is missing."]);
  });

  it("does not ask for an LLPIN on a new incorporation", () => {
    expect(caseDetailWarnings({ ...llp, client_cin_number: "", purpose: "mca_registration" }, two)).toEqual([]);
  });

  it("warns on a wrong PAN kind and a GST number that does not carry it", () => {
    expect(caseDetailWarnings({ ...llp, client_pan_number: "AAACZ0000Z" }, two)).toContain("PAN does not look like one for this ownership type.");
    expect(caseDetailWarnings({ ...llp, client_gst_number: "33BBBFZ0000Z1Z5" }, two)).toContain("GST number does not carry the entity PAN.");
  });

  it("checks the people list", () => {
    const w = caseDetailWarnings(llp, [{ full_name: "Arjun", pan: "AAAFZ0000Z" }]);
    expect(w).toContain("Expected at least 2 designated partners; 1 listed.");
    expect(w).toContain("PAN for Arjun is not a person's PAN.");
    expect(w).toContain("Mark the authorised signatory.");
  });

  it("claims nothing about a list it cannot read", () => {
    expect(caseDetailWarnings(llp, null)).toEqual([]);
  });

  it("has a people rule for every ownership type", () => {
    for (const type of ENTITY_TYPES) expect(CASE_PEOPLE_RULES[type]).toBeDefined();
  });
});

describe("warn, never stop", () => {
  it("saves a case with none of the details", () => {
    expect(createCaseSchema.safeParse({ case_source: "direct", purpose: "gst_registration", client_name: "ZZ", client_entity_type: "llp", rate: 1, tenure_months: 11, billing_mode: "gst_direct" }).success).toBe(true);
  });

  it("saves a person with a wrongly formed PAN", () => {
    const r = casePeopleSchema.safeParse({ people: [{ full_name: "Arjun", pan: "nope" }] });
    expect(r.success && r.data.people[0].pan).toBe("NOPE");
  });

  it("never accepts a full Aadhaar number", () => {
    expect(casePeopleSchema.safeParse({ people: [{ full_name: "A", aadhaar_last4: "123456789012" }] }).success).toBe(false);
  });
});
