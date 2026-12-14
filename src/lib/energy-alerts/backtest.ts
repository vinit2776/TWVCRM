// Replays a rule over the last N days of the real ledger so the number can be chosen
// against history instead of guessed: "this would have sent 6 emails, not 140".

import { addDays, istToday, type HolidayEntry, type LedgerBucket } from "@/lib/energy-baseline";
import { emptyState, outOfRange, SLOT_MS, stepSlot, type RuleParams } from "./engine";
import { makeBaselineCtx, typicalFor } from "./baseline";

export const BACKTEST_DAYS = 14;
const IST_OFFSET = "+05:30";

export interface BacktestDay {
  date: string;
  outSlots: number;
  episodes: number;
  emails: number;
  held: number;
}

export interface BacktestResult {
  days: number; // days that had a usable baseline and readings
  outSlots: number; // emails a "mail every out-of-band slot" alert would send
  episodes: number;
  emails: number; // with the protections, after the daily cap
  held: number;
  perDay: BacktestDay[];
}

export function dateStartMs(date: string): number {
  return new Date(`${date}T00:00:00${IST_OFFSET}`).getTime();
}

export function backtestRule(
  rows: LedgerBucket[],
  holidays: HolidayEntry[],
  p: RuleParams,
  dailyCap: number,
  now: Date = new Date(),
  sendResolved = true
): BacktestResult {
  const today = istToday(now);
  const ctx = makeBaselineCtx(rows, holidays, today);
  const result: BacktestResult = { days: 0, outSlots: 0, episodes: 0, emails: 0, held: 0, perDay: [] };

  // Carried from day to day, as the live run does: an alert open at midnight stays open.
  let state = emptyState();
  for (let i = BACKTEST_DAYS; i >= 1; i--) {
    const date = addDays(today, -i);
    const curve = ctx.curves.get(date);
    const { typical, low, high, peers } = typicalFor(ctx, date);
    if (!curve || peers === 0 || typical.every((v) => v == null)) continue;

    const start = dateStartMs(date);
    const day: BacktestDay = { date, outSlots: 0, episodes: 0, emails: 0, held: 0 };
    for (let k = 0; k < 96; k++) {
      const actual = curve[k];
      const usual = typical[k];
      if (actual != null && usual != null && outOfRange(actual, low[k] ?? usual, high[k] ?? usual, p) !== 0) day.outSlots++;
      const step = stepSlot(state, { tsMs: start + k * SLOT_MS, actualKw: actual, typicalKw: usual, lowKw: low[k], highKw: high[k] }, p);
      state = step.state;
      if (step.opened) day.episodes++;
      step.effects.forEach((e) => { if (e.kind === "resolved" && !sendResolved) return; if (day.emails < dailyCap) day.emails++; else day.held++; });
    }
    result.days++;
    result.outSlots += day.outSlots; result.episodes += day.episodes; result.emails += day.emails; result.held += day.held;
    result.perDay.push(day);
  }
  return result;
}
