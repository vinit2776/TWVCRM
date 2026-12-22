"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { History, Loader2 } from "lucide-react";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { LineHistory, MonthPoint } from "@/lib/procurement/item-history";

type Payload = { lines: LineHistory[]; consumption_available: boolean };

const CHIP = "inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap";
const TONE = {
  bad: "bg-red-100 text-red-700",
  warn: "bg-amber-100 text-amber-800",
  ok: "bg-emerald-100 text-emerald-700",
  muted: "bg-slate-100 text-slate-600",
};

function priceBadge(l: LineHistory) {
  if (l.price_flag === "first") return { tone: TONE.warn, text: "First purchase" };
  if (l.price_flag === "unknown") return { tone: TONE.muted, text: "No rate to compare" };
  const pct = l.price_change_percent ?? 0;
  if (l.price_flag === "up") return { tone: TONE.bad, text: `▲ ${pct}% vs last buy` };
  if (l.price_flag === "down") return { tone: TONE.ok, text: `▼ ${Math.abs(pct)}% vs last buy` };
  return { tone: TONE.ok, text: "Same as last buy" };
}

function stockBadge(l: LineHistory, available: boolean) {
  if (!available) return null;
  if (l.unit_mismatch) return { tone: TONE.muted, text: "Usage logged in another unit" };
  if (!l.has_consumption) return { tone: TONE.muted, text: "No usage logged" };
  if (l.months_of_stock == null) return { tone: TONE.muted, text: "Not enough usage history" };
  return {
    tone: l.stock_flag === "high" ? TONE.warn : TONE.ok,
    text: `${l.months_of_stock} mo of stock`,
  };
}

function Bars({ data, unit }: { data: MonthPoint[]; unit: string }) {
  const w = 400, h = 170, m = 24;
  const max = Math.max(...data.map((d) => d.quantity), 1);
  const slot = (w - 2 * m) / data.length;
  const bw = slot - 10;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" role="img" aria-label={`Monthly consumption in ${unit}`}>
      {data.map((d, i) => {
        const x = m + i * slot + 5;
        const bh = ((h - 50) * d.quantity) / max;
        const y = h - 26 - bh;
        return (
          <g key={d.key}>
            <rect x={x} y={y} width={bw} height={bh} rx={3} fill="currentColor" className="text-purple-600" opacity={d.in_progress ? 0.4 : 1} />
            <text x={x + bw / 2} y={y - 4} textAnchor="middle" fontSize={11} fill="currentColor">{d.quantity}</text>
            <text x={x + bw / 2} y={h - 10} textAnchor="middle" fontSize={11} fill="currentColor" opacity={0.6}>{d.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

function PriceLine({ points, current }: { points: { label: string; rate: number }[]; current: number | null }) {
  const w = 400, h = 170, m = 30;
  const vals = points.map((p) => p.rate).concat(current != null ? [current] : []);
  const mn = Math.min(...vals) * 0.95;
  const mx = Math.max(...vals) * 1.03;
  const sx = (i: number) => m + (i * (w - 2 * m)) / Math.max(points.length - 1, 1);
  const sy = (v: number) => h - 28 - ((h - 50) * (v - mn)) / (mx - mn || 1);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" role="img" aria-label="Price paid per unit over time">
      {current != null && (
        <line x1={m} x2={w - m} y1={sy(current)} y2={sy(current)} stroke="#dc2626" strokeDasharray="4 3" />
      )}
      <polyline fill="none" stroke="#7c3aed" strokeWidth={2} points={points.map((p, i) => `${sx(i)},${sy(p.rate)}`).join(" ")} />
      {points.map((p, i) => (
        <g key={`${p.label}-${i}`}>
          <circle cx={sx(i)} cy={sy(p.rate)} r={3.5} fill="#7c3aed" />
          <text x={sx(i)} y={sy(p.rate) - 8} textAnchor="middle" fontSize={11} fill="currentColor">{p.rate}</text>
          <text x={sx(i)} y={h - 10} textAnchor="middle" fontSize={11} fill="currentColor" opacity={0.6}>{p.label}</text>
        </g>
      ))}
    </svg>
  );
}

function Tile({ value, label, tone }: { value: string; label: string; tone?: string }) {
  return (
    <div className="rounded-lg border p-2.5">
      <div className={`text-lg font-semibold ${tone ?? ""}`}>{value}</div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
    </div>
  );
}

function Detail({ l, consumptionAvailable }: { l: LineHistory; consumptionAvailable: boolean }) {
  // Oldest first for the price trend; purchases arrive newest first.
  const trend = [...l.purchases].reverse().map((p) => ({
    label: new Date(p.date).toLocaleDateString("en-IN", { month: "short", year: "2-digit" }),
    rate: p.rate,
  }));
  const pct = l.price_change_percent;
  return (
    <div className="mt-3 space-y-4 border-l-2 border-purple-500 pl-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Tile value={l.rate == null ? "—" : formatCurrency(l.rate)} label="this bill's rate" />
        <Tile value={l.last_rate == null ? "—" : formatCurrency(l.last_rate)} label={l.last_date ? `last paid (${formatDate(l.last_date)})` : "last paid"} />
        <Tile
          value={pct == null ? "new" : `${pct > 0 ? "+" : ""}${pct}%`}
          label="change vs last buy"
          tone={l.price_flag === "up" ? "text-red-600" : l.price_flag === "down" ? "text-emerald-600" : ""}
        />
        {consumptionAvailable && (
          <>
            <Tile value={l.this_month == null ? "—" : `${l.this_month} ${l.unit}`} label="used this month (to date)" />
            <Tile value={l.last_month == null ? "—" : `${l.last_month} ${l.unit}`} label="used last month" />
            <Tile
              value={l.months_of_stock == null ? "—" : `${l.months_of_stock} mo`}
              label={l.avg_monthly ? `stock this order covers (avg ${l.avg_monthly}/mo)` : "stock this order covers"}
              tone={l.stock_flag === "high" ? "text-amber-600" : ""}
            />
          </>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {consumptionAvailable && (
          <div>
            <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Consumption per month (all centres)</p>
            {l.has_consumption ? (
              <>
                <Bars data={l.consumption} unit={l.unit} />
                <p className="text-[11px] text-muted-foreground">Lighter bar = month in progress</p>
              </>
            ) : (
              <p className="rounded border border-dashed p-3 text-xs text-muted-foreground">
                {l.unit_mismatch
                  ? `Usage for this item is logged in a different unit from this order (${l.unit}), so it is not compared.`
                  : l.matched_by === "catalogue"
                    ? "No consumption has been logged for this item in the last 6 months."
                    : "This line is not linked to a catalogue item, so usage cannot be looked up."}
              </p>
            )}
          </div>
        )}
        {trend.length > 0 && (
          <div>
            <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Price paid per unit</p>
            <PriceLine points={[...trend, { label: "This bill", rate: l.rate ?? 0 }].filter((p) => p.rate > 0)} current={l.rate} />
            <p className="text-[11px] text-muted-foreground">Dashed line = this bill&apos;s rate</p>
          </div>
        )}
      </div>

      <div>
        <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Past purchases</p>
        {l.purchases.length === 0 ? (
          <p className="text-xs text-muted-foreground">First purchase of this item — nothing to compare.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-[10px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-2 py-1 text-left font-medium">Date</th>
                  <th className="px-2 py-1 text-left font-medium">Vendor</th>
                  <th className="px-2 py-1 text-left font-medium">PO / Bill</th>
                  <th className="px-2 py-1 text-right font-medium">Qty</th>
                  <th className="px-2 py-1 text-right font-medium">Rate</th>
                  <th className="px-2 py-1 text-right font-medium">This bill vs it</th>
                </tr>
              </thead>
              <tbody>
                {l.purchases.map((p) => {
                  const d = l.rate != null && p.rate > 0 ? Math.round(((l.rate - p.rate) / p.rate) * 100) : null;
                  return (
                    <tr key={`${p.po_id}-${p.rate}-${p.date}`} className="border-b last:border-0">
                      <td className="px-2 py-1 whitespace-nowrap">{formatDate(p.date)}</td>
                      <td className="px-2 py-1">
                        {p.vendor_name}
                        {p.name_match && <span className="ml-1 rounded border px-1 text-[10px] text-muted-foreground">name match</span>}
                      </td>
                      <td className="px-2 py-1 whitespace-nowrap">
                        <Link href={`/procurement/orders/${p.po_id}`} target="_blank" className="text-primary hover:underline">{p.po_number}</Link>
                        {p.bill_number && <span className="text-muted-foreground"> / {p.bill_number}</span>}
                      </td>
                      <td className="px-2 py-1 text-right whitespace-nowrap">{p.quantity.toLocaleString("en-IN")} {p.unit}</td>
                      <td className="px-2 py-1 text-right whitespace-nowrap">{formatCurrency(p.rate)}</td>
                      <td className="px-2 py-1 text-right">
                        {d == null ? "—" : (
                          <span className={`${CHIP} ${d >= 5 ? TONE.bad : d <= -5 ? TONE.ok : TONE.muted}`}>{d > 0 ? "+" : ""}{d}%</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {l.vendors.length > 0 && (
        <div>
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">By vendor</p>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-[10px] uppercase tracking-wide text-muted-foreground">
                  <th className="px-2 py-1 text-left font-medium">Vendor</th>
                  <th className="px-2 py-1 text-right font-medium">Buys</th>
                  <th className="px-2 py-1 text-right font-medium">Avg rate</th>
                  <th className="px-2 py-1 text-right font-medium">Lowest</th>
                  <th className="px-2 py-1 text-right font-medium">Latest</th>
                </tr>
              </thead>
              <tbody>
                {l.vendors.map((v) => (
                  <tr key={v.vendor_id} className="border-b last:border-0">
                    <td className="px-2 py-1">{v.vendor_name}</td>
                    <td className="px-2 py-1 text-right">{v.buys}</td>
                    <td className="px-2 py-1 text-right">{formatCurrency(v.avg_rate)}</td>
                    <td className="px-2 py-1 text-right">{formatCurrency(v.lowest_rate)}</td>
                    <td className="px-2 py-1 text-right">{formatCurrency(v.latest_rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Bill review: per line, price vs the last purchase and (goods) months of
 * stock; click a line for the full history. Read-only.
 */
export function BillItemHistory({ billId }: { billId: string }) {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/procurement/bills/${billId}/item-history`)
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const json = (await res.json()) as Payload;
        if (cancelled) return;
        setData(json);
        setOpen(json.lines.find((l) => l.price_flag === "up")?.line_id ?? null);
      })
      .catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [billId]);

  if (error) return <p className="text-xs text-muted-foreground">Item history could not be loaded. Reload the page to try again.</p>;
  if (!data) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading item history…
      </div>
    );
  }
  if (data.lines.length === 0) return null;

  return (
    <div className="rounded-lg border bg-white/60 p-3">
      <div className="mb-2 flex items-center gap-2">
        <History className="h-3.5 w-3.5 text-purple-700" />
        <span className="text-xs font-semibold uppercase tracking-wide text-purple-800">Item history</span>
        <span className="text-[11px] text-muted-foreground">Click a line to see past purchases{data.consumption_available ? " and usage" : ""}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b text-[10px] uppercase tracking-wide text-muted-foreground">
              <th className="px-2 py-1.5 text-left font-medium">Item</th>
              <th className="px-2 py-1.5 text-right font-medium">Qty</th>
              <th className="px-2 py-1.5 text-right font-medium">Rate</th>
              <th className="px-2 py-1.5 text-left font-medium">Price</th>
              {data.consumption_available && <th className="px-2 py-1.5 text-left font-medium">Usage</th>}
            </tr>
          </thead>
          <tbody>
            {data.lines.map((l) => {
              const pb = priceBadge(l);
              const sb = stockBadge(l, data.consumption_available);
              const isOpen = open === l.line_id;
              return (
                <tr
                  key={l.line_id}
                  onClick={() => setOpen(isOpen ? null : l.line_id)}
                  className={`cursor-pointer border-b last:border-0 hover:bg-muted/40 ${isOpen ? "bg-muted/40" : ""}`}
                  aria-expanded={isOpen}
                >
                  <td className="px-2 py-1.5">{l.item_name}</td>
                  <td className="px-2 py-1.5 text-right whitespace-nowrap">{l.quantity.toLocaleString("en-IN")} {l.unit}</td>
                  <td className="px-2 py-1.5 text-right whitespace-nowrap">{l.rate == null ? "—" : formatCurrency(l.rate)}</td>
                  <td className="px-2 py-1.5"><span className={`${CHIP} ${pb.tone}`}>{pb.text}</span></td>
                  {data.consumption_available && (
                    <td className="px-2 py-1.5">{sb && <span className={`${CHIP} ${sb.tone}`}>{sb.text}</span>}</td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {data.lines.map((l) => open === l.line_id && (
        <div key={l.line_id}>
          <p className="mt-3 text-xs font-semibold">{l.item_name} — history</p>
          <Detail l={l} consumptionAvailable={data.consumption_available} />
        </div>
      ))}
    </div>
  );
}
