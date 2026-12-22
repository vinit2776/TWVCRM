import { describe, expect, it } from "vitest";
import { cycleOfDate } from "@/lib/procurement/amc-visit-reports";
import { cycleSpan } from "@/lib/procurement/service-report-period";
import { fullContractValue, isSplit, maxCycleCost, planRunningCorrection, poSchedule } from "@/lib/procurement/amc-schedule";

const plain = { amc_start_date: "2026-10-01", amc_end_date: "2028-09-30", billing_cycle: "quarterly", unit_cost_per_cycle: 15000 };
// Two quarters kept, then half-years at 30,000.
const split = { ...plain, billing_cycle: "half_yearly", unit_cost_per_cycle: 30000, cycle_split_after: 2, previous_billing_cycle: "quarterly", previous_unit_cost_per_cycle: 15000 };

describe("poSchedule", () => {
  it("is the plain schedule for a contract that never changed", () => {
    const s = poSchedule(plain);
    expect(s).toHaveLength(8);
    expect(s[0]).toMatchObject({ n: 1, from: "2026-10-01", to: "2026-12-31", cycle: "quarterly", amount: 15000 });
    expect(isSplit(plain)).toBe(false);
    expect(fullContractValue(plain)).toBe(120000);
  });

  it("keeps the first cycles and follows the new cycle after them, numbered across the whole contract", () => {
    const s = poSchedule(split);
    expect(s.map((c) => [c.n, c.cycle, c.from, c.to, c.amount])).toEqual([
      [1, "quarterly", "2026-10-01", "2026-12-31", 15000],
      [2, "quarterly", "2027-01-01", "2027-03-31", 15000],
      [3, "half_yearly", "2027-04-01", "2027-09-30", 30000],
      [4, "half_yearly", "2027-10-01", "2028-03-31", 30000],
      [5, "half_yearly", "2028-04-01", "2028-09-30", 30000],
    ]);
    expect(fullContractValue(split)).toBe(120000);
  });

  it("is empty without dates or a cycle", () => {
    expect(poSchedule({ billing_cycle: "monthly" })).toEqual([]);
    expect(poSchedule({ amc_start_date: "2026-10-01", amc_end_date: "2027-09-30" })).toEqual([]);
  });

  it("gives the same spans and visit cycles as before for an unchanged contract", () => {
    expect(cycleSpan(plain, 3)).toEqual({ from: "2027-04-01", to: "2027-06-30" });
    expect(cycleOfDate(plain, "2027-05-10")?.n).toBe(3);
  });

  it("finds a cycle's span and a visit's cycle on a changed contract", () => {
    expect(cycleSpan(split, 2)).toEqual({ from: "2027-01-01", to: "2027-03-31" });
    expect(cycleSpan(split, 4)).toEqual({ from: "2027-10-01", to: "2028-03-31" });
    expect(cycleOfDate(split, "2027-05-10")?.n).toBe(3);
    expect(cycleOfDate(split, "2028-01-10")?.n).toBe(4);
    expect(cycleSpan(split, 6)).toBeNull();
  });
});

describe("planRunningCorrection", () => {
  it("lets a changed contract be corrected again from the same or an earlier point", () => {
    const r = planRunningCorrection(split, { cycle: "monthly", keep: 2 });
    expect(r.ok && r.rows.filter((x) => !x.kept)).toHaveLength(18);
    expect(r.ok && r.newCost).toBe(5000);
    expect(planRunningCorrection(split, { cycle: "monthly", keep: 3 }).ok).toBe(false);
  });
  it("can return to the original cycle, total unchanged", () => {
    const r = planRunningCorrection(split, { cycle: "quarterly", keep: 2 });
    expect(r.ok && r.newCost).toBe(15000);
  });
  it("needs a start point that is a whole number of kept cycles", () => {
    expect(planRunningCorrection(plain, { cycle: "yearly", keep: 0 }).ok).toBe(false);
    expect(planRunningCorrection(plain, { cycle: "yearly", keep: 8 }).ok).toBe(false);
  });
  it("refuses an amount that does not split to the paisa", () => {
    const odd = { ...plain, unit_cost_per_cycle: 100.01 };
    const r = planRunningCorrection(odd, { cycle: "monthly", keep: 2 });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain("to the paisa");
  });
});

describe("maxCycleCost", () => {
  it("allows the higher of the two per-cycle costs", () => {
    expect(maxCycleCost(split)).toBe(30000);
    expect(maxCycleCost({ unit_cost_per_cycle: 5000, previous_unit_cost_per_cycle: 15000 })).toBe(15000);
    expect(maxCycleCost(plain)).toBe(15000);
  });
});
