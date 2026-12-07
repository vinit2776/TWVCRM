import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkAgreementDates, applyExecutionDate, todayInIndia, CHOOSE_PRINT_FORMAT } from "@/lib/agreement-dates";

const stamp = { format: "stamp", stampIssueDate: "2027-01-10", executionDate: "2027-01-10", startDate: "2027-01-10" };

describe("checkAgreementDates", () => {
  it("needs a print format", () => {
    expect(checkAgreementDates({ format: null }).error).toBe(CHOOSE_PRINT_FORMAT);
  });
  it("asks nothing more of A4", () => {
    expect(checkAgreementDates({ format: "a4" })).toEqual({ error: null, warning: null });
  });
  it.each(["stamp", "estamp"])("needs both dates on %s", (format) => {
    expect(checkAgreementDates({ format, executionDate: "2027-01-10" }).error).toContain("stamp issue date");
    expect(checkAgreementDates({ format, stampIssueDate: "2027-01-10" }).error).toContain("execution date");
  });
  it("allows execution on the day of issue and blocks the day before", () => {
    expect(checkAgreementDates(stamp).error).toBeNull();
    expect(checkAgreementDates({ ...stamp, executionDate: "2027-01-09" }).error).toContain("can't be before");
  });
  it("only warns when the term starts before the stamp was issued", () => {
    const r = checkAgreementDates({ ...stamp, startDate: "2027-01-01T00:00:00Z" });
    expect(r.error).toBeNull();
    expect(r.warning).toContain("starts before");
  });
});

describe("printed date", () => {
  it("is the execution date once recorded, and untouched otherwise", () => {
    const v: Record<string, unknown> = { agreement_date: "today", execution_date: "2027-01-05" };
    applyExecutionDate(v);
    expect(v.agreement_date).toBe("5 January 2027");
    const w: Record<string, unknown> = { agreement_date: "today" };
    applyExecutionDate(w);
    expect(w.agreement_date).toBe("today");
  });
  it("takes today from India, not UTC", () => {
    expect(todayInIndia(new Date("2027-01-01T20:00:00Z"))).toBe("2027-01-02");
  });
});

// Route handlers aren't unit-tested here, so check each route that makes a signing copy asks.
describe("signing-copy routes", () => {
  it.each(["preview-stamp", "stamp-sign-seal", "sign", "record-hand-stamp"])("%s calls the print gate", (route) => {
    const src = readFileSync(join(process.cwd(), "src/app/api/cases/[id]/leave-license", route, "route.ts"), "utf8");
    expect(src).toContain("agreementPrintGate(");
  });
});
