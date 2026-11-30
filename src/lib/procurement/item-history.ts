/**
 * Item history for the vendor-bill review: what was paid for the same item
 * before, who sold it, and how much of it is actually used each month.
 *
 * Pure functions only. The route loads the rows; everything that decides
 * what the reviewer is told lives here so it can be unit-tested.
 */

/** Price moves at or above this share of the last price are flagged. */
export const PRICE_UP_FLAG_PERCENT = 5;
/** Months of consumption shown in the trend, current month included. */
export const CONSUMPTION_MONTHS = 6;
/** An order covering more than this many months of usage is flagged. */
export const STOCK_COVER_FLAG_MONTHS = 3;

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export type PastPurchase = {
  po_id: string;
  po_number: string;
  bill_number: string | null;
  date: string; // ISO timestamp of the PO
  vendor_id: string;
  vendor_name: string;
  quantity: number;
  unit: string;
  rate: number;
  /** True when the line was matched by name because it has no catalogue item. */
  name_match: boolean;
};

export type ConsumptionRow = { logged_at: string; quantity: number; unit: string };

export type MonthPoint = { key: string; label: string; quantity: number; in_progress: boolean };

export type VendorSummary = {
  vendor_id: string;
  vendor_name: string;
  buys: number;
  avg_rate: number;
  lowest_rate: number;
  latest_rate: number;
};

export type LineHistory = {
  line_id: string;
  item_name: string;
  unit: string;
  quantity: number;
  rate: number | null;
  matched_by: "catalogue" | "name" | "none";
  purchases: PastPurchase[];
  vendors: VendorSummary[];
  last_rate: number | null;
  last_date: string | null;
  /** Rate vs the most recent purchase, rounded %; null when there is none. */
  price_change_percent: number | null;
  price_flag: "up" | "same" | "down" | "first" | "unknown";
  consumption: MonthPoint[];
  this_month: number | null;
  last_month: number | null;
  /** True when consumption was logged in a different unit from the order. */
  unit_mismatch: boolean;
  has_consumption: boolean;
  avg_monthly: number | null;
  /** Months of usage this order covers; null when it cannot be worked out. */
  months_of_stock: number | null;
  stock_flag: "high" | "ok" | "unknown";
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Calendar month in IST as `{y, m}` (m = 0–11). */
function istMonth(d: Date): { y: number; m: number } {
  const ist = new Date(d.getTime() + IST_OFFSET_MS);
  return { y: ist.getUTCFullYear(), m: ist.getUTCMonth() };
}

const keyOf = (y: number, m: number) => `${y}-${String(m + 1).padStart(2, "0")}`;

/** The last `count` calendar months ending at `now`'s month, oldest first. */
export function monthWindow(now: Date, count = CONSUMPTION_MONTHS): { key: string; label: string }[] {
  const { y, m } = istMonth(now);
  const out: { key: string; label: string }[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const total = y * 12 + m - i;
    const yy = Math.floor(total / 12);
    const mm = total % 12;
    out.push({ key: keyOf(yy, mm), label: MONTHS[mm] });
  }
  return out;
}

/** Start (UTC ISO) of the oldest month in the window, for the query filter. */
export function windowStartIso(now: Date, count = CONSUMPTION_MONTHS): string {
  const first = monthWindow(now, count)[0].key;
  const [y, m] = first.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1) - IST_OFFSET_MS).toISOString();
}

export function buildConsumptionSeries(rows: ConsumptionRow[], now: Date, count = CONSUMPTION_MONTHS): MonthPoint[] {
  const window = monthWindow(now, count);
  const totals = new Map<string, number>();
  for (const r of rows) {
    const { y, m } = istMonth(new Date(r.logged_at));
    const k = keyOf(y, m);
    totals.set(k, (totals.get(k) ?? 0) + Number(r.quantity));
  }
  return window.map((w, i) => ({
    key: w.key,
    label: w.label,
    quantity: Math.round((totals.get(w.key) ?? 0) * 100) / 100,
    in_progress: i === window.length - 1,
  }));
}

/**
 * Average monthly usage over the finished months, starting from the first
 * month that has any usage (so a newly stocked item is not averaged with
 * months before it existed). Null when no finished month qualifies.
 */
export function averageMonthlyUsage(series: MonthPoint[]): number | null {
  const finished = series.filter((p) => !p.in_progress);
  const first = finished.findIndex((p) => p.quantity > 0);
  if (first === -1) return null;
  const counted = finished.slice(first);
  const sum = counted.reduce((a, p) => a + p.quantity, 0);
  return Math.round((sum / counted.length) * 100) / 100;
}

export function priceChangePercent(rate: number, lastRate: number): number | null {
  if (!(lastRate > 0)) return null;
  return Math.round(((rate - lastRate) / lastRate) * 100);
}

export function priceFlag(pct: number | null, hasHistory: boolean): LineHistory["price_flag"] {
  if (!hasHistory) return "first";
  if (pct == null) return "unknown";
  if (pct >= PRICE_UP_FLAG_PERCENT) return "up";
  if (pct <= -PRICE_UP_FLAG_PERCENT) return "down";
  return "same";
}

export function summariseVendors(purchases: PastPurchase[]): VendorSummary[] {
  const by = new Map<string, PastPurchase[]>();
  for (const p of purchases) by.set(p.vendor_id, [...(by.get(p.vendor_id) ?? []), p]);
  return [...by.values()]
    .map((list) => {
      const sorted = [...list].sort((a, b) => b.date.localeCompare(a.date));
      const rates = list.map((p) => p.rate);
      return {
        vendor_id: list[0].vendor_id,
        vendor_name: list[0].vendor_name,
        buys: list.length,
        avg_rate: Math.round((rates.reduce((a, b) => a + b, 0) / rates.length) * 100) / 100,
        lowest_rate: Math.min(...rates),
        latest_rate: sorted[0].rate,
      };
    })
    .sort((a, b) => a.avg_rate - b.avg_rate);
}

export type LineInput = {
  line_id: string;
  item_name: string;
  unit: string;
  quantity: number;
  rate: number | null;
  item_id: string | null;
};

export function buildLineHistory(args: {
  line: LineInput;
  purchases: PastPurchase[];
  consumption: ConsumptionRow[];
  now: Date;
}): LineHistory {
  const { line, consumption, now } = args;
  const purchases = [...args.purchases].sort((a, b) => b.date.localeCompare(a.date));
  const latest = purchases[0] ?? null;
  const pct = line.rate != null && latest ? priceChangePercent(line.rate, latest.rate) : null;

  // Usage is only trusted when logged in the unit the order is placed in.
  const sameUnit = consumption.filter((c) => c.unit === line.unit);
  const unit_mismatch = consumption.length > 0 && sameUnit.length === 0;
  const series = buildConsumptionSeries(sameUnit, now);
  const has_consumption = sameUnit.length > 0;
  const avg = has_consumption ? averageMonthlyUsage(series) : null;
  const months = avg && avg > 0 ? Math.round((line.quantity / avg) * 10) / 10 : null;

  return {
    line_id: line.line_id,
    item_name: line.item_name,
    unit: line.unit,
    quantity: line.quantity,
    rate: line.rate,
    matched_by: line.item_id ? "catalogue" : purchases.length > 0 ? "name" : "none",
    purchases,
    vendors: summariseVendors(purchases),
    last_rate: latest?.rate ?? null,
    last_date: latest?.date ?? null,
    price_change_percent: pct,
    price_flag: line.rate == null ? "unknown" : priceFlag(pct, purchases.length > 0),
    consumption: has_consumption ? series : [],
    this_month: has_consumption ? series[series.length - 1].quantity : null,
    last_month: has_consumption && series.length > 1 ? series[series.length - 2].quantity : null,
    unit_mismatch,
    has_consumption,
    avg_monthly: avg,
    months_of_stock: months,
    stock_flag: months == null ? "unknown" : months > STOCK_COVER_FLAG_MONTHS ? "high" : "ok",
  };
}
