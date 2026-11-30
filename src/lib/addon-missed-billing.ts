import {
  addonLineForMonth,
  itemMatchesAddon,
  monthWindow,
  type AddonTerms,
  type StatementSection,
} from "@/lib/addon-billing";

/**
 * A recurring add-on added (or back-dated) after a month's rent invoice was
 * already issued never reaches that invoice: issued invoices are not edited, and
 * the monthly run only bills the following month. These helpers work out what
 * that month's share of the add-on is, so it can be raised as its own invoice.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface IssuedRentStatement {
  id: string;
  statement_number: string | null;
  period_start: string;
  period_end: string;
  tax_percentage: number;
  line_items: StatementSection[] | null;
}

export interface MissedAddonBilling {
  statement_id: string;
  statement_number: string | null;
  /** First and last day of the add-on's share inside that statement's period. */
  from: string;
  to: string;
  days: number;
  days_in_month: number;
  subtotal: number;
  tax_percentage: number;
  tax: number;
  total: number;
  /** YYYY-MM — with the add-on id, identifies this invoice so it is never raised twice. */
  month_key: string;
  /** e.g. "Nov 20–30". */
  period_label: string;
}

export interface MissedAddonResult {
  missed: MissedAddonBilling[];
  /** Issued statements that span several months: a person has to price those by hand. */
  byHand: Array<{ statement_number: string | null; period_start: string; period_end: string }>;
}

/** Marker kept in the ad-hoc invoice's internal note, so a repeat click is recognised. */
export function addonBillingMarker(addonId: string, monthKey: string): string {
  return `[addon-prorata:${addonId}:${monthKey}]`;
}

function periodLabel(from: string, to: string): string {
  const mon = (ymd: string) => MONTH_NAMES[Number(ymd.slice(5, 7)) - 1];
  const day = (ymd: string) => Number(ymd.slice(8, 10));
  return `${mon(from)} ${day(from)}–${day(to)}`;
}

/**
 * For one add-on, the issued rent statements that do not carry it, and what the
 * customer owes for the days each one covers. A statement already holding a line
 * for this add-on is skipped.
 */
export function missedAddonBilling(addon: AddonTerms, statements: IssuedRentStatement[]): MissedAddonResult {
  const result: MissedAddonResult = { missed: [], byHand: [] };
  if (!addon.is_active) return result;

  for (const stmt of statements) {
    const sameMonth = stmt.period_start.slice(0, 7) === stmt.period_end.slice(0, 7);
    const sections = stmt.line_items ?? [];
    // Carried either as the monthly line or as the pro-rata line a first invoice prints
    // ("Pro-Rata <name> (Nov 20–30)"), whose amount is a part of the month and so has no rate to match.
    const proRataName = `Pro-Rata ${addon.description}`;
    const alreadyCarried = sections.some((s) =>
      (s.items ?? []).some((item) => itemMatchesAddon(item, addon) || String(item.description ?? "").startsWith(proRataName)),
    );
    if (alreadyCarried) continue;

    const month = monthWindow(stmt.period_start);
    // A statement may cover only part of its month (a pro-rata first invoice),
    // so the add-on's share is limited to the statement's own days.
    const window = {
      first: stmt.period_start > month.first ? stmt.period_start : month.first,
      last: stmt.period_end < month.last ? stmt.period_end : month.last,
      days: month.days,
    };
    const line = addonLineForMonth(addon, window);
    if (!line) continue;

    if (!sameMonth) {
      result.byHand.push({ statement_number: stmt.statement_number, period_start: stmt.period_start, period_end: stmt.period_end });
      continue;
    }

    const days = Number(line.days_used ?? window.days);
    const clip = (d: string, lo: string, hi: string) => (d < lo ? lo : d > hi ? hi : d);
    const from = clip(addon.effective_from, window.first, window.last);
    const to = addon.effective_until ? clip(addon.effective_until, window.first, window.last) : window.last;
    const subtotal = round2(Number(line.amount));
    const tax = round2(subtotal * (stmt.tax_percentage / 100));
    result.missed.push({
      statement_id: stmt.id,
      statement_number: stmt.statement_number,
      from,
      to,
      days,
      days_in_month: month.days,
      subtotal,
      tax_percentage: stmt.tax_percentage,
      tax,
      total: round2(subtotal + tax),
      month_key: stmt.period_start.slice(0, 7),
      period_label: periodLabel(from, to),
    });
  }
  return result;
}
