import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkAgreementDates, applyExecutionDate, caseEndAfterStartChange, todayInIndia, CHOOSE_PRINT_FORMAT, VALID_FROM_BEFORE_EXECUTION,
} from "@/lib/agreement-dates";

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
  it.each(["a4", "stamp", "estamp"])("warns, without blocking, when valid from is before execution on %s", (format) => {
    const r = checkAgreementDates({ ...stamp, format, startDate: "2027-01-09T00:00:00Z" });
    expect(r).toEqual({ error: null, warning: VALID_FROM_BEFORE_EXECUTION });
  });
  it("accepts valid from on or after the execution date", () => {
    expect(checkAgreementDates(stamp).warning).toBeNull();
    expect(checkAgreementDates({ ...stamp, startDate: "2027-03-01" }).warning).toBeNull();
  });
});

describe("case end date after valid from moves", () => {
  const kase = { start_date: "2027-01-10", end_date: "2027-12-09", tenure_months: 11 };
  it("follows a derived end date later or earlier", () => {
    expect(caseEndAfterStartChange(kase, "2027-01-20")).toBe("2027-12-19");
    expect(caseEndAfterStartChange(kase, "2027-01-05")).toBe("2027-12-04");
  });
  it("never pulls back an end date set by a renewal", () => {
    expect(caseEndAfterStartChange({ ...kase, end_date: "2028-11-09" }, "2027-01-20")).toBe("2028-11-09");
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
