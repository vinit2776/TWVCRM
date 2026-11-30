import { describe, it, expect } from "vitest";
import {
  averageMonthlyUsage,
  buildConsumptionSeries,
  buildLineHistory,
  monthWindow,
  priceChangePercent,
  priceFlag,
  summariseVendors,
  type PastPurchase,
} from "@/lib/procurement/item-history";

const NOW = new Date("2026-11-24T06:00:00Z");

const buy = (over: Partial<PastPurchase>): PastPurchase => ({
  po_id: "p1",
  po_number: "PO-1",
  bill_number: "VB-1",
  date: "2026-10-14T00:00:00Z",
  vendor_id: "v1",
  vendor_name: "Sparkle",
  quantity: 30,
  unit: "can",
  rate: 440,
  name_match: false,
  ...over,
});

describe("monthWindow", () => {
  it("lists six months ending in the current one, oldest first", () => {
    expect(monthWindow(NOW).map((m) => m.key)).toEqual([
      "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11",
    ]);
  });
  it("crosses a year boundary", () => {
    expect(monthWindow(new Date("2027-02-10T00:00:00Z"), 3).map((m) => m.key)).toEqual([
      "2026-12", "2027-01", "2027-02",
    ]);
  });
  it("uses IST, so late 31 Oct UTC is already November", () => {
    expect(monthWindow(new Date("2026-10-31T19:00:00Z"), 1)[0].key).toBe("2026-11");
  });
});

describe("buildConsumptionSeries", () => {
  it("sums per month, fills empty months with 0, marks the current one in progress", () => {
    const s = buildConsumptionSeries(
      [
        { logged_at: "2026-10-03T05:00:00Z", quantity: 10, unit: "can" },
        { logged_at: "2026-10-20T05:00:00Z", quantity: 24, unit: "can" },
        { logged_at: "2026-11-02T05:00:00Z", quantity: 12, unit: "can" },
      ],
      NOW,
    );
    expect(s.map((p) => p.quantity)).toEqual([0, 0, 0, 0, 34, 12]);
    expect(s[5].in_progress).toBe(true);
    expect(s[4].in_progress).toBe(false);
  });
});

describe("averageMonthlyUsage", () => {
  const pt = (quantity: number, in_progress = false) => ({ key: "k", label: "l", quantity, in_progress });
  it("ignores the month in progress", () => {
    expect(averageMonthlyUsage([pt(30), pt(30), pt(500, true)])).toBe(30);
  });
  it("starts at the first month with usage, so a new item is not diluted", () => {
    expect(averageMonthlyUsage([pt(0), pt(0), pt(20), pt(40), pt(5, true)])).toBe(30);
  });
  it("is null when nothing was used in a finished month", () => {
    expect(averageMonthlyUsage([pt(0), pt(0), pt(9, true)])).toBeNull();
  });
});

describe("price change", () => {
  it("computes percent vs last", () => {
    expect(priceChangePercent(520, 440)).toBe(18);
    expect(priceChangePercent(440, 440)).toBe(0);
    expect(priceChangePercent(100, 0)).toBeNull();
  });
  it("flags up, down, same and first", () => {
    expect(priceFlag(18, true)).toBe("up");
    expect(priceFlag(-8, true)).toBe("down");
    expect(priceFlag(3, true)).toBe("same");
    expect(priceFlag(null, false)).toBe("first");
  });
});

describe("summariseVendors", () => {
  it("groups by vendor, cheapest average first", () => {
    const v = summariseVendors([
      buy({ vendor_id: "a", vendor_name: "A", rate: 450, date: "2026-06-01T00:00:00Z" }),
      buy({ vendor_id: "a", vendor_name: "A", rate: 455, date: "2026-08-01T00:00:00Z" }),
      buy({ vendor_id: "b", vendor_name: "B", rate: 440 }),
    ]);
    expect(v.map((x) => x.vendor_name)).toEqual(["B", "A"]);
    expect(v[1]).toMatchObject({ buys: 2, lowest_rate: 450, latest_rate: 455, avg_rate: 452.5 });
  });
});

describe("buildLineHistory", () => {
  const line = { line_id: "l1", item_name: "Floor cleaner 5L", unit: "can", quantity: 40, rate: 520, item_id: "i1" };
  const use = (month: string, q: number, unit = "can") => ({ logged_at: `${month}-10T05:00:00Z`, quantity: q, unit });

  it("flags a price rise against the most recent purchase and reports stock cover", () => {
    const h = buildLineHistory({
      line,
      purchases: [buy({ rate: 455, date: "2026-08-02T00:00:00Z" }), buy({ rate: 440 })],
      consumption: [use("2026-06", 28), use("2026-07", 31), use("2026-08", 30), use("2026-09", 36), use("2026-10", 34), use("2026-11", 12)],
      now: NOW,
    });
    expect(h.last_rate).toBe(440);
    expect(h.price_change_percent).toBe(18);
    expect(h.price_flag).toBe("up");
    expect(h.this_month).toBe(12);
    expect(h.last_month).toBe(34);
    expect(h.avg_monthly).toBe(31.8);
    expect(h.months_of_stock).toBe(1.3);
    expect(h.stock_flag).toBe("ok");
  });

  it("flags more than three months of stock", () => {
    const h = buildLineHistory({ line: { ...line, quantity: 100 }, purchases: [], consumption: [use("2026-09", 20), use("2026-10", 20)], now: NOW });
    expect(h.months_of_stock).toBe(5);
    expect(h.stock_flag).toBe("high");
  });

  it("calls a first purchase first and never guesses usage", () => {
    const h = buildLineHistory({ line: { ...line, item_id: null }, purchases: [], consumption: [], now: NOW });
    expect(h.price_flag).toBe("first");
    expect(h.matched_by).toBe("none");
    expect(h.has_consumption).toBe(false);
    expect(h.months_of_stock).toBeNull();
    expect(h.stock_flag).toBe("unknown");
  });

  it("does not compare usage logged in a different unit", () => {
    const h = buildLineHistory({ line, purchases: [], consumption: [use("2026-10", 150, "litre")], now: NOW });
    expect(h.unit_mismatch).toBe(true);
    expect(h.has_consumption).toBe(false);
    expect(h.months_of_stock).toBeNull();
  });

  it("marks a name-matched line", () => {
    const h = buildLineHistory({ line: { ...line, item_id: null }, purchases: [buy({ name_match: true })], consumption: [], now: NOW });
    expect(h.matched_by).toBe("name");
  });
});
