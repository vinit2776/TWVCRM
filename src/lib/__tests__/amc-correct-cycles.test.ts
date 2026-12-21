import { describe, expect, it } from "vitest";
import { canCorrectCycles, correctionBlocker, planCorrection, spreadVisits } from "@/lib/procurement/amc-correct-cycles";

describe("canCorrectCycles", () => {
  it("allows admin, manager and office admin only", () => {
    for (const r of ["admin", "manager", "office_admin"]) expect(canCorrectCycles(r)).toBe(true);
    for (const r of ["floor_manager", "accounts", "fms", null, undefined]) expect(canCorrectCycles(r)).toBe(false);
  });
});

describe("planCorrection", () => {
  const base = { start: "2026-04-01", end: "2027-03-31" };
  it("splits a yearly contract into half-years and keeps the total", () => {
    const p = planCorrection({ ...base, cycle: "half_yearly", total: 54000 });
    expect(p.ok && p.count).toBe(2);
    expect(p.ok && p.perCycle).toBe(27000);
    expect(p.ok && p.rows.map((r) => [r.from, r.to])).toEqual([["2026-04-01", "2026-09-30"], ["2026-10-01", "2027-03-31"]]);
  });
  it("splits into months", () => {
    const p = planCorrection({ ...base, cycle: "monthly", total: 60000 });
    expect(p.ok && p.count).toBe(12);
    expect(p.ok && p.perCycle).toBe(5000);
  });
  it("refuses a split that is not exact to the paisa", () => {
    const p = planCorrection({ ...base, cycle: "quarterly", total: 10000.01 });
    expect(p.ok).toBe(false);
    expect(!p.ok && p.error).toContain("does not split evenly");
  });
  it("needs dates and a value", () => {
    expect(planCorrection({ start: null, end: base.end, cycle: "monthly", total: 100 }).ok).toBe(false);
    expect(planCorrection({ ...base, cycle: "monthly", total: 0 }).ok).toBe(false);
  });
});

describe("spreadVisits", () => {
  it("spreads evenly", () => {
    expect(spreadVisits(4, "half_yearly", 2)).toEqual([2, 2]);
    expect(spreadVisits(4, "quarterly", 4)).toEqual([1, 1, 1, 1]);
  });
  it("adds up and leaves gaps when visits are fewer than cycles", () => {
    const d = spreadVisits(4, "monthly", 12);
    expect(d.reduce((a, b) => a + b, 0)).toBe(4);
    expect(d.filter((n) => n === 0)).toHaveLength(8);
  });
  it("is empty for no cycles", () => {
    expect(spreadVisits(4, "monthly", 0)).toEqual([]);
  });
});

describe("correctionBlocker", () => {
  const ok = { terminated: false, poStatus: "ordered", openingCycles: 0, serviceReports: 0, bills: 0, visitReports: 0, visitsUsed: 1, newVisits: 4 };
  it("is clear for an untouched contract", () => {
    expect(correctionBlocker(ok)).toBeNull();
  });
  it("blocks each thing that ties a cycle down", () => {
    expect(correctionBlocker({ ...ok, terminated: true })).toContain("terminated");
    expect(correctionBlocker({ ...ok, poStatus: "pending" })).toContain("ordered");
    expect(correctionBlocker({ ...ok, openingCycles: 1 })).toContain("settled before");
    expect(correctionBlocker({ ...ok, serviceReports: 1 })).toContain("service report");
    expect(correctionBlocker({ ...ok, visitReports: 1 })).toContain("visit report");
    expect(correctionBlocker({ ...ok, bills: 1 })).toContain("invoice");
  });
  it("keeps visits at or above what is used", () => {
    expect(correctionBlocker({ ...ok, newVisits: 0, visitsUsed: 1 })).toContain("already used");
    expect(correctionBlocker({ ...ok, newVisits: 1, visitsUsed: 1 })).toBeNull();
    expect(correctionBlocker({ ...ok, newVisits: null })).toBeNull();
  });
});
