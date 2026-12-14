/**
 * Virtual Office terms. A term is whole months plus a few extra days (the 11
 * months 29 days agreement) and carries ONE upfront fee: the fee is never
 * multiplied by the term. Pure date maths in UTC, on YYYY-MM-DD strings.
 */

export interface VoTerm {
  key: string;
  months: number;
  extraDays: number;
  label: string;
}

export const VO_TERMS: readonly VoTerm[] = [
  { key: "11m", months: 11, extraDays: 0, label: "11 months" },
  { key: "11m29d", months: 11, extraDays: 29, label: "11 months 29 days" },
  { key: "22m", months: 22, extraDays: 0, label: "22 months" },
  { key: "24m", months: 24, extraDays: 0, label: "24 months" },
  { key: "33m", months: 33, extraDays: 0, label: "33 months" },
  { key: "36m", months: 36, extraDays: 0, label: "36 months" },
];

export const VO_TERM_OTHER_KEY = "other";
export const VO_TERM_MAX_EXTRA_DAYS = 30;

export function termLabel(months: number | null | undefined, extraDays: number | null | undefined): string {
  if (!months || months <= 0) return "";
  const m = `${months} month${months === 1 ? "" : "s"}`;
  return extraDays && extraDays > 0 ? `${m} ${extraDays} day${extraDays === 1 ? "" : "s"}` : m;
}

/** The select key for a stored term; "other" for a month count not in the list, "" for none. */
export function termKeyFor(months: number | null | undefined, extraDays: number | null | undefined): string {
  if (!months || months <= 0) return "";
  const hit = VO_TERMS.find((t) => t.months === months && t.extraDays === (extraDays ?? 0));
  return hit ? hit.key : VO_TERM_OTHER_KEY;
}

function parseDate(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}/.test(iso)) return null;
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Same day of the month `months` later; a 31st landing in a short month becomes that month's last day. */
function addMonthsClamped(d: Date, months: number): Date {
  const day = d.getUTCDate();
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target;
}

function addDays(d: Date, days: number): Date {
  return new Date(d.getTime() + days * 86_400_000);
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Last day of the term: start + months (+ extra days), minus one day.
 * A term with extra days never runs past 12 months less 2 days after its whole
 * months, so a start in late February or early March (short February) cannot
 * end after the next anniversary. 1 Jan 2027 for 11 months 29 days ends 29 Dec 2027.
 * Returns null when the start or term is missing or invalid.
 */
export function termEndDate(
  startDate: string | null | undefined,
  months: number | null | undefined,
  extraDays: number | null | undefined = 0,
): string | null {
  if (!startDate || !months || months <= 0) return null;
  const start = parseDate(startDate);
  if (!start) return null;
  const extra = extraDays && extraDays > 0 ? Math.min(Math.floor(extraDays), VO_TERM_MAX_EXTRA_DAYS) : 0;
  const wholeMonths = addMonthsClamped(start, months);
  const end = addDays(addDays(wholeMonths, extra), -1);
  if (extra === 0) return iso(addDays(wholeMonths, -1));
  const cap = addDays(addMonthsClamped(start, months + 1), -2);
  return iso(end.getTime() <= cap.getTime() ? end : cap);
}
