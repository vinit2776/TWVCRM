import { describe, it, expect } from "vitest";
import { breakdownState, breakdownCounts, reportCoverError, canDecideNow } from "@/lib/procurement/amc-breakdown";
import { canDecideCover } from "@/lib/procurement/amc-access";

const bd = (cover_status: string | null, extra = {}) => ({ event_type: "breakdown", cover_status, ...extra });

describe("breakdownState", () => {
  it("is open until the vendor report sets a cover answer", () => {
    expect(breakdownState(bd(null))).toBe("open");
  });
  it("maps each cover answer", () => {
    expect(breakdownState(bd("covered"))).toBe("covered");
    expect(breakdownState(bd("unsure"))).toBe("check");
    expect(breakdownState(bd("not_covered"))).toBe("not_covered");
  });
  it("ignores visits, remote help and voided breakdowns", () => {
    expect(breakdownState({ event_type: "preventive", cover_status: null })).toBeNull();
    expect(breakdownState({ event_type: "remote_support" })).toBeNull();
    expect(breakdownState(bd(null, { voided_at: "2026-12-01" }))).toBeNull();
  });
});

describe("breakdownCounts", () => {
  it("counts only what still needs someone", () => {
    const c = breakdownCounts([bd(null), bd("unsure"), bd("not_covered"), bd("covered"), { event_type: "preventive" }]);
    expect(c).toEqual({ open: 1, check: 1, notCovered: 1 });
  });
});

describe("reportCoverError", () => {
  it("needs a reason for not covered", () => {
    expect(reportCoverError({ cover_status: "not_covered" })).toMatch(/why/i);
    expect(reportCoverError({ cover_status: "not_covered", not_covered_reason: "  " })).toMatch(/why/i);
    expect(reportCoverError({ cover_status: "not_covered", not_covered_reason: "Spare parts" })).toBeNull();
    expect(reportCoverError({ cover_status: "covered" })).toBeNull();
    expect(reportCoverError({ cover_status: "unsure" })).toBeNull();
  });
});

describe("who decides cover", () => {
  it("office admin settles only the unsure ones; admin and manager may overrule", () => {
    expect(canDecideNow("check", "office_admin")).toBe(true);
    expect(canDecideNow("covered", "office_admin")).toBe(false);
    expect(canDecideNow("not_covered", "office_admin")).toBe(false);
    expect(canDecideNow("not_covered", "admin")).toBe(true);
    expect(canDecideNow("covered", "manager")).toBe(true);
    expect(canDecideNow("open", "admin")).toBe(false);
    expect(canDecideNow("check", "floor_manager")).toBe(false);
  });
  it("role list", () => {
    expect(canDecideCover("floor_manager")).toBe(false);
    expect(canDecideCover("office_admin")).toBe(true);
    expect(canDecideCover(null)).toBe(false);
  });
});
