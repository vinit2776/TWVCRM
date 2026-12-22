import { describe, expect, it } from "vitest";
import {
  cycleOfDate,
  unlockLine,
  visitReportsInCycle,
  visitsPerCycle,
  visitsWithoutReport,
} from "@/lib/procurement/amc-visit-reports";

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
    expect(visitReportsInCycle(events, span)).toBe(2);
  });
  it("counts a visit on any asset of a combined contract", () => {
    const events = [ev({ asset_id: "a" }), ev({ asset_id: "b", event_date: "2026-06-01" })];
    expect(visitReportsInCycle(events, span)).toBe(2);
  });
});

describe("visitsWithoutReport", () => {
  it("counts counted visits with no file, not voided", () => {
    const e = (o: Record<string, unknown>) => ({ event_type: "preventive", report_file_url: null, ...o });
    expect(visitsWithoutReport([e({}), e({ report_file_url: "https://x/f.pdf" }), e({ voided_at: "2026-06-01" }), e({ event_type: "breakdown" })])).toBe(1);
  });
});

describe("unlockLine", () => {
  it("says the invoice is open and the rest can follow", () => {
    expect(unlockLine(true, "half-year")).toContain("invoice can be uploaded now");
    expect(unlockLine(false, "half-year")).toContain("already open");
  });
});

describe("visitsPerCycle", () => {
  it("spreads visits across payment cycles", () => {
    expect(visitsPerCycle(2, 4)).toEqual([2, 2]);
    expect(visitsPerCycle(2, 5)).toEqual([2, 3]);
    expect(visitsPerCycle(4, 4)).toEqual([1, 1, 1, 1]);
  });
  it("leaves some cycles without a visit when visits are fewer", () => {
    const d = visitsPerCycle(12, 4);
    expect(d.reduce((a, b) => a + b, 0)).toBe(4);
    expect(d.filter((n) => n === 0)).toHaveLength(8);
  });
  it("is empty for no cycles", () => {
    expect(visitsPerCycle(0, 4)).toEqual([]);
  });
});
