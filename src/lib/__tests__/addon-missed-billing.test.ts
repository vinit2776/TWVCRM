import { describe, expect, it } from "vitest";
import { addonBillingMarker, missedAddonBilling, type IssuedRentStatement } from "../addon-missed-billing";
import type { AddonTerms } from "../addon-billing";

const valet: AddonTerms = {
  description: "Valet Parking",
  amount: 3000,
  effective_from: "2026-11-20",
  effective_until: null,
  is_active: true,
};

const prorata: IssuedRentStatement = {
  id: "s1",
  statement_number: "BS-0001",
  period_start: "2026-11-20",
  period_end: "2026-11-30",
  tax_percentage: 18,
  line_items: [{ label: "Rent", items: [{ description: "Pro-Rata Workspace Fee (Nov 20–30)", amount: 10000 }] }],
};

describe("missedAddonBilling", () => {
  it("prices the add-on for the days an issued pro-rata statement covers", () => {
    const { missed, byHand } = missedAddonBilling(valet, [prorata]);
    expect(byHand).toEqual([]);
    expect(missed).toHaveLength(1);
    // 11 of 30 days of 3000
    expect(missed[0]).toMatchObject({ days: 11, days_in_month: 30, subtotal: 1100, tax: 198, total: 1298, month_key: "2026-11", period_label: "Nov 20–30" });
  });

  it("limits the share to the statement's own days, not the whole month", () => {
    const early = { ...valet, effective_from: "2026-11-01" };
    expect(missedAddonBilling(early, [prorata]).missed[0].days).toBe(11);
  });

  it("starts from the add-on's own start date when it begins mid-statement", () => {
    const late = { ...valet, effective_from: "2026-11-25" };
    const [row] = missedAddonBilling(late, [prorata]).missed;
    expect(row.days).toBe(6);
    expect(row.from).toBe("2026-11-25");
    expect(row.to).toBe("2026-11-30");
  });

  it("skips a statement that already carries the add-on", () => {
    const carried = {
      ...prorata,
      line_items: [{ label: "Rent", items: [{ description: "Valet Parking", amount: 1100, monthly_rate: 3000 }] }],
    };
    expect(missedAddonBilling(valet, [carried]).missed).toEqual([]);
  });

  it("skips a first invoice that already prints the add-on as a pro-rata line", () => {
    const withLine = {
      ...prorata,
      line_items: [{ label: "Rent", items: [{ description: "Pro-Rata Valet Parking (Nov 20–30)", amount: 1100 }] }],
    };
    expect(missedAddonBilling(valet, [withLine]).missed).toEqual([]);
  });

  it("prices a full-month add-on on a proposal invoice covering a whole month", () => {
    const first: IssuedRentStatement = { ...prorata, period_start: "2026-11-01", period_end: "2026-11-30", line_items: [{ type: "rent", label: "Proposal Items", items: [{ description: "Private cabin", amount: 20000 }] }] };
    const parking = { ...valet, description: "Car parking charges", amount: 3500, effective_from: "2026-11-01" };
    const [row] = missedAddonBilling(parking, [first]).missed;
    expect(row).toMatchObject({ days: 30, subtotal: 3500, tax: 630, total: 4130, month_key: "2026-11" });
  });

  it("skips a statement the add-on has not started by", () => {
    const december = { ...valet, effective_from: "2026-12-01" };
    expect(missedAddonBilling(december, [prorata]).missed).toEqual([]);
  });

  it("leaves a statement spanning several months for a person", () => {
    const multi = { ...prorata, period_start: "2026-11-20", period_end: "2026-12-31" };
    const { missed, byHand } = missedAddonBilling(valet, [multi]);
    expect(missed).toEqual([]);
    expect(byHand).toHaveLength(1);
  });

  it("bills nothing for a paused add-on", () => {
    expect(missedAddonBilling({ ...valet, is_active: false }, [prorata]).missed).toEqual([]);
  });

  it("builds a stable marker per add-on and month", () => {
    expect(addonBillingMarker("abc", "2026-11")).toBe("[addon-prorata:abc:2026-11]");
  });
});
