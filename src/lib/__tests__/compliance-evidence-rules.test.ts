import { describe, it, expect } from "vitest";
import { checkRequirement, complianceUpdateError, requiredDocumentsSettled, type EvidenceDocument } from "@/lib/compliance-evidence-rules";
import { COMPLIANCE_CHECKLISTS, DOCUMENT_CHECKLISTS } from "@/lib/constants";

const doc = (document_type: string, status = "pending", is_required = true): EvidenceDocument =>
  ({ document_type, label: document_type, status, is_required });
const llp = [doc("pan_card_llp"), doc("partner_pan"), doc("coi"), doc("llp_agreement")];
const pass = (checkName: string, documents: EvidenceDocument[], note = "", role = "admin") =>
  complianceUpdateError({ status: "passed", checkName, documents, note, role });

describe("passing a compliance check", () => {
  it("needs its documents approved, not merely uploaded", () => {
    expect(pass("PAN number format verified", llp)).toBe("Upload and approve before passing: pan_card_llp, partner_pan.");
    expect(pass("PAN number format verified", [doc("pan_card_llp", "uploaded")])).toMatch(/Upload and approve/);
    expect(pass("PAN number format verified", [doc("pan_card_llp", "approved"), doc("partner_pan", "waived")])).toBeNull();
  });

  it("needs a note where there is nothing to upload", () => {
    expect(pass("No blacklist match on entity or directors", llp)).toMatch(/Note what was checked/);
    expect(pass("No blacklist match on entity or directors", llp, "Searched MCA defaulters")).toBeNull();
    expect(pass("Address unit available at requested location", llp)).toBeNull();
  });

  it("asks for a note rather than blocking a case without the slot", () => {
    expect(checkRequirement("Address proof matches state of registration", llp)).toMatchObject({ missing: [], needsNote: true });
  });

  it("holds the documents check until every required document is settled", () => {
    expect(pass("All required documents approved", [doc("coi", "approved"), doc("moa")])).toMatch(/moa/);
    expect(pass("All required documents approved", [doc("coi", "approved"), doc("moa", "pending", false)])).toBeNull();
  });

  it("always allows a fail", () => {
    expect(complianceUpdateError({ status: "failed", checkName: "PAN number format verified", documents: llp, note: "", role: "sales_rep" })).toBeNull();
  });

  it("limits waiving to admin or manager with a reason", () => {
    const waive = (role: string, note: string) => complianceUpdateError({ status: "waived", checkName: "PAN number format verified", documents: llp, note, role });
    expect(waive("coordinator", "Seen the original")).toMatch(/Only an admin or manager/);
    expect(waive("manager", "ok")).toMatch(/reason/);
    expect(waive("manager", "Seen the original")).toBeNull();
  });
});

describe("rules cover the checklists", () => {
  const names = [...new Set(Object.values(COMPLIANCE_CHECKLISTS).flat().map((c) => c.check_name))];

  it("never passes a listed check silently when nothing is approved", () => {
    for (const [purpose, byEntity] of Object.entries(DOCUMENT_CHECKLISTS)) {
      for (const slots of Object.values(byEntity)) {
        const documents = slots.map((s) => doc(s.type, "pending", s.required));
        for (const { check_name } of COMPLIANCE_CHECKLISTS[purpose] ?? []) {
          if (check_name === "Address unit available at requested location") continue;
          expect(pass(check_name, documents), `${purpose}: ${check_name}`).not.toBeNull();
        }
      }
    }
    expect(names.length).toBeGreaterThan(10);
  });

  it("asks for an address proof on every GST registration list", () => {
    for (const slots of Object.values(DOCUMENT_CHECKLISTS.gst_registration)) {
      expect(slots.some((s) => s.type === "address_proof")).toBe(true);
    }
  });
});

describe("case approval", () => {
  it("waits for required documents", () => {
    expect(requiredDocumentsSettled([doc("coi")])).toBe(false);
    expect(requiredDocumentsSettled([doc("coi", "approved"), doc("moa", "waived"), doc("x", "pending", false)])).toBe(true);
  });
});
