import { describe, expect, it } from "vitest";
import {
  cycleOfDate,
  unlockLine,
  unlockProgress,
  visitReportsInCycle,
  visitsRequiredPerCycle,
} from "@/lib/procurement/amc-visit-reports";

describe("visitsRequiredPerCycle", () => {
  it("is one when visits are fewer than or equal to cycles", () => {
    expect(visitsRequiredPerCycle(4, 12)).toBe(1);
    expect(visitsRequiredPerCycle(4, 4)).toBe(1);
  });
  it("splits visits across cycles", () => {
    expect(visitsRequiredPerCycle(4, 2)).toBe(2);
    expect(visitsRequiredPerCycle(5, 2)).toBe(3);
  });
  it("is one when visits or cycles are unknown", () => {
    expect(visitsRequiredPerCycle(null, 2)).toBe(1);
    expect(visitsRequiredPerCycle(4, null)).toBe(1);
    expect(visitsRequiredPerCycle(0, 2)).toBe(1);
  });
});

describe("cycleOfDate", () => {
  const po = { amc_start_date: "2026-04-01", amc_end_date: "2027-03-31", billing_cycle: "half_yearly" };
  it("finds the half-year a date is in", () => {
    expect(cycleOfDate(po, "2026-05-10")?.n).toBe(1);
    expect(cycleOfDate(po, "2026-10-01")?.n).toBe(2);
  });
  it("is null outside the term or without dates", () => {
    expect(cycleOfDate(po, "2027-04-02")).toBeNull();
    expect(cycleOfDate({ billing_cycle: "half_yearly" }, "2026-05-10")).toBeNull();
  });
});

describe("visitReportsInCycle", () => {
  const span = { from: "2026-04-01", to: "2026-09-30" };
  const ev = (over: Record<string, unknown>) => ({
    asset_id: null, event_type: "preventive", event_date: "2026-05-01", report_file_url: "https://x/f.pdf", ...over,
  });
  it("counts only reported, counted visits inside the cycle", () => {
    const events = [
      ev({}),
      ev({ event_date: "2026-08-01" }),
      ev({ report_file_url: null }),
      ev({ event_type: "breakdown" }),
      ev({ event_date: "2026-10-02" }),
      ev({ voided_at: "2026-06-01" }),
    ];
    expect(visitReportsInCycle(events, span, [])).toBe(2);
  });
  it("uses the lowest count across assets on a combined contract", () => {
    const events = [ev({ asset_id: "a" }), ev({ asset_id: "a", event_date: "2026-06-01" }), ev({ asset_id: "b" })];
    expect(visitReportsInCycle(events, span, ["a", "b"])).toBe(1);
  });
});

describe("unlock", () => {
  it("says what is left", () => {
    expect(unlockProgress(2, 1).met).toBe(false);
    expect(unlockProgress(2, 2).met).toBe(true);
    expect(unlockLine(unlockProgress(2, 1), "half-year")).toBe("1 of 2 visit reports are in for this half-year. The invoice unlocks after the last one.");
    expect(unlockLine(unlockProgress(3, 1), "half-year")).toContain("2 more");
    expect(unlockLine(unlockProgress(2, 2), "half-year")).toContain("All 2 visit reports");
  });
});
