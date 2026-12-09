import { describe, it, expect } from "vitest";
import { planComplianceSync, type SyncCheck } from "@/lib/case-compliance-sync";
import type { EvidenceDocument } from "@/lib/compliance-evidence-rules";
import { CASE_DOCUMENT_REVIEW_ROLES } from "@/lib/constants";

const doc = (document_type: string, status: string): EvidenceDocument => ({ document_type, label: document_type, status, is_required: true });
const check = (check_name: string, status = "pending"): SyncCheck => ({ id: check_name, check_name, status });
const names = (list: SyncCheck[]) => list.map((c) => c.check_name);

const PAN = "PAN number format verified";
const ADHAAR = "Aadhaar linked to mobile (OTP capable)";
const ALL = "All required documents approved";

describe("compliance follows the documents", () => {
  it("passes a document check once all its documents are approved", () => {
    const docs = [doc("pan_card_llp", "approved"), doc("partner_pan", "uploaded")];
    expect(names(planComplianceSync([check(PAN)], docs).pass)).toEqual([]);
    expect(names(planComplianceSync([check(PAN)], [docs[0], doc("partner_pan", "approved")]).pass)).toEqual([PAN]);
  });

  it("leaves what a document cannot show to a person", () => {
    const docs = [doc("partner_aadhaar", "approved")];
    const plan = planComplianceSync([check(ADHAAR), check("No blacklist match on entity or directors"), check("Address unit available at requested location")], docs);
    expect(plan.pass).toEqual([]);
  });

  it("settles the all-documents check with the last document", () => {
    expect(names(planComplianceSync([check(ALL)], [doc("coi", "approved"), doc("moa", "waived")]).pass)).toEqual([ALL]);
  });

  it("does not pass on waivers alone", () => {
    expect(planComplianceSync([check(PAN)], [doc("pan_card_llp", "waived")]).pass).toEqual([]);
  });

  it("reopens a passed check when its document is rejected or replaced", () => {
    for (const status of ["rejected", "uploaded", "pending"]) {
      expect(names(planComplianceSync([check(PAN, "passed")], [doc("pan_card_llp", status)]).reopen)).toEqual([PAN]);
    }
  });

  it("never overrides a failed or waived check", () => {
    const docs = [doc("pan_card_llp", "approved")];
    expect(planComplianceSync([check(PAN, "failed"), check(PAN, "waived")], docs)).toEqual({ pass: [], reopen: [] });
  });

  it("lets coordinators approve documents", () => {
    expect(CASE_DOCUMENT_REVIEW_ROLES).toContain("coordinator");
  });
});
