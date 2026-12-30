// Month-wise history and search for petty cash. A month is the calendar month in India.

export const PC_PAGE_SIZE = 50;

export interface PcSearchRow {
  slip_id: string;
  line_id: string | null;
  slip_number: string;
  person_id: string | null;
  person_name: string;
  slip_kind: "cash" | "claim" | "box";
  slip_status: string;
  purpose: string;
  paid_back_at: string | null;
  slip_date: string;
  amount: number;
  description: string | null;
  line_kind: string | null;
  line_status: string | null;
  voucher_no: string | null;
  head_name: string | null;
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isMonth = (m: string | null | undefined): m is string => !!m && MONTH.test(m);

export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return d.toISOString().slice(0, 7);
}

/** First day of the month and of the next one, as dates and as instants in India time. */
export function monthRange(month: string) {
  const start = `${month}-01`;
  const end = `${shiftMonth(month, 1)}-01`;
  return { start, end, startAt: `${start}T00:00:00+05:30`, endAt: `${end}T00:00:00+05:30` };
}

export const monthLabel = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

/** What to match. "1,200" finds 1200; % and _ are taken literally. */
export function searchPattern(q: string): string {
  let text = q.trim();
  if (/^[\d,]+(\.\d+)?$/.test(text)) text = text.replace(/,/g, "");
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
