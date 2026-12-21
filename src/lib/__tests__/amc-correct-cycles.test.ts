import { describe, expect, it } from "vitest";
import { canCorrectCycles, correctionBlocker, firstFittingKeep, keepChoices, planAnyCorrection, planCorrection, spreadVisits, spreadVisitsOver, touchedCycles } from "@/lib/procurement/amc-correct-cycles";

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
  const ok = { terminated: false, poStatus: "ordered", touched: 0, totalCycles: 4, splitAfter: null, bills: 0, visitsUsed: 1, newVisits: 4 };
  it("is clear for an untouched contract and for a running one", () => {
    expect(correctionBlocker(ok)).toBeNull();
    expect(correctionBlocker({ ...ok, touched: 2 })).toBeNull();
  });
  it("blocks a terminated or unordered contract", () => {
    expect(correctionBlocker({ ...ok, terminated: true })).toContain("terminated");
    expect(correctionBlocker({ ...ok, poStatus: "pending" })).toContain("ordered");
  });
  it("blocks a contract whose every cycle already has something filed", () => {
    expect(correctionBlocker({ ...ok, touched: 4 })).toContain("Every cycle");
    expect(correctionBlocker({ ...ok, touched: 3 })).toBeNull();
  });
  it("blocks an invoice with no report to anchor it", () => {
    expect(correctionBlocker({ ...ok, bills: 1 })).toContain("invoice");
    expect(correctionBlocker({ ...ok, bills: 1, touched: 1 })).toBeNull();
  });
  it("blocks a second change once the new cycles have something filed", () => {
    expect(correctionBlocker({ ...ok, splitAfter: 2, touched: 3 })).toContain("already changed once");
    expect(correctionBlocker({ ...ok, splitAfter: 2, touched: 2 })).toBeNull();
  });
  it("keeps visits at or above what is used", () => {
    expect(correctionBlocker({ ...ok, newVisits: 0, visitsUsed: 1 })).toContain("already used");
    expect(correctionBlocker({ ...ok, newVisits: 1, visitsUsed: 1 })).toBeNull();
    expect(correctionBlocker({ ...ok, newVisits: null })).toBeNull();
  });
});

describe("running contracts", () => {
  // Oct 2026 to Sep 2028, quarterly at 15,000: 8 quarters, 120,000.
  const po = { amc_start_date: "2026-10-01", amc_end_date: "2028-09-30", billing_cycle: "quarterly", unit_cost_per_cycle: 15000 };

  it("touchedCycles is the highest opening or report cycle", () => {
    expect(touchedCycles(0, [])).toBe(0);
    expect(touchedCycles(1, [2, 3])).toBe(3);
  });

  it("offers start points from the last filed cycle to the one before the end", () => {
    expect(keepChoices(po, 0)).toEqual([]);
    expect(keepChoices(po, 1)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("keeps the first cycles and re-splits the rest, total unchanged", () => {
    const r = planAnyCorrection(po, { cycle: "half_yearly", touched: 1, keep: 2 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.mode).toBe("running");
    expect(r.plan.rows.map((x) => [x.n, x.cycle, x.amount, x.kept])).toEqual([
      [1, "quarterly", 15000, true],
      [2, "quarterly", 15000, true],
      [3, "half_yearly", 30000, false],
      [4, "half_yearly", 30000, false],
      [5, "half_yearly", 30000, false],
    ]);
    expect(r.plan.rows.reduce((a, x) => a + x.amount, 0)).toBe(120000);
    expect(r.plan.rows[2].from).toBe("2027-04-01");
    expect(r.plan.rows[4].to).toBe("2028-09-30");
  });

  it("refuses a start point where the new cycle does not line up", () => {
    const r = planAnyCorrection(po, { cycle: "half_yearly", touched: 1, keep: 1 });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain("do not split into whole");
  });

  it("refuses to move a cycle that has something filed", () => {
    expect(planAnyCorrection(po, { cycle: "monthly", touched: 3, keep: 2 }).ok).toBe(false);
  });

  it("finds the first start point that fits", () => {
    expect(firstFittingKeep(po, 1, "half_yearly")).toBe(2);
    expect(firstFittingKeep(po, 3, "half_yearly")).toBe(4);
    expect(firstFittingKeep(po, 1, "monthly")).toBe(1);
  });

  it("re-splits the whole contract when nothing is filed", () => {
    const r = planAnyCorrection(po, { cycle: "yearly", touched: 0, keep: null });
    expect(r.ok && r.plan.mode).toBe("whole");
    expect(r.ok && r.plan.newCost).toBe(60000);
  });

  it("spreads visits by cycle length over uneven cycles", () => {
    expect(spreadVisitsOver(8, [{ cycle: "quarterly" }, { cycle: "quarterly" }, { cycle: "half_yearly" }, { cycle: "half_yearly" }, { cycle: "half_yearly" }])).toEqual([1, 1, 2, 2, 2]);
  });
});
