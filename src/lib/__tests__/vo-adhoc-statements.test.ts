import { describe, expect, it } from "vitest";
import { adhocFollowupOff, isFoldedAdhoc, ownedByVoReminder, VO_STATEMENT_OR } from "@/lib/vo-adhoc-statements";

const adhoc = { statement_type: "usage", created_via: "adhoc_invoice", case_id: "c1" };

describe("vo adhoc statements", () => {
  it("recognises a case ad-hoc invoice only with a case", () => {
    expect(isFoldedAdhoc(adhoc)).toBe(true);
    expect(isFoldedAdhoc({ ...adhoc, case_id: null })).toBe(false);
    expect(isFoldedAdhoc({ ...adhoc, created_via: "auto" })).toBe(false);
    expect(isFoldedAdhoc({ ...adhoc, statement_type: "vo_case" })).toBe(false);
  });
  it("old cron keeps ad-hoc in off and dry run, drops it when live", () => {
    expect(ownedByVoReminder(adhoc, "off")).toBe(false);
    expect(ownedByVoReminder(adhoc, "dry_run")).toBe(false);
    expect(ownedByVoReminder(adhoc, "live")).toBe(true);
  });
  it("VO statement types are always owned by the VO reminder", () => {
    expect(ownedByVoReminder({ statement_type: "vo_renewal" }, "off")).toBe(true);
  });
  it("a non-case ad-hoc invoice is never folded", () => {
    expect(ownedByVoReminder({ ...adhoc, case_id: null }, "live")).toBe(false);
  });
  it("follow-up off keeps it out", () => {
    expect(adhocFollowupOff(adhoc, { followup_enabled: false })).toBe(true);
    expect(adhocFollowupOff(adhoc, { followup_enabled: true })).toBe(false);
    expect(adhocFollowupOff(adhoc, null)).toBe(false);
  });
  it("filter names the adhoc branch", () => {
    expect(VO_STATEMENT_OR).toContain("and(created_via.eq.adhoc_invoice,case_id.not.is.null)");
  });
});
