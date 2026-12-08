/**
 * Totals behind the lead profile's "Billing snapshot": money actually received
 * from a customer. Pure module so the counting rules can be tested.
 */

import { bookingPaymentMarker } from "@/lib/booking-pi-statement";

export interface BookingReceipt {
  id: string;
  amount: number | string | null;
  created_at: string;
}

export interface StatementReceipt {
  amount: number | string | null;
  payment_date: string;
  payment_reference?: string | null;
  /** Whether the statement belongs to one of the lead's contracts or only a proposal. */
  source: "contract" | "proposal";
}

export interface ContractReceipt {
  amount: number | string | null;
  payment_date: string;
}

/** YYYY-MM in IST regardless of server timezone. */
function istMonthKey(iso: string): string {
  const d = new Date(iso);
  const year = d.toLocaleString("en-CA", { timeZone: "Asia/Kolkata", year: "numeric" });
  const month = d.toLocaleString("en-CA", { timeZone: "Asia/Kolkata", month: "2-digit" });
  return `${year}-${month}`;
}

/** First day (YYYY-MM-DD) of the Indian financial year that `now` falls in. */
export function financialYearStartDate(now: Date): string {
  const [year, month] = istMonthKey(now.toISOString()).split("-").map(Number);
  return `${month >= 4 ? year : year - 1}-04-01`;
}

/** Every month from `from` to `to` inclusive, both YYYY-MM. */
function monthRange(from: string, to: string): string[] {
  const keys: string[] = [];
  let [year, month] = from.split("-").map(Number);
  let key = from;
  while (key <= to) {
    keys.push(key);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    key = `${year}-${String(month).padStart(2, "0")}`;
  }
  return keys;
}

const round = (n: number) => Math.round(n * 100) / 100;

export function summariseLeadReceipts(input: {
  bookingPayments: BookingReceipt[];
  statementPayments: StatementReceipt[];
  contractPayments: ContractReceipt[];
  /** YYYY-MM-DD the graph starts at; null starts at the first receipt. */
  fromDate: string | null;
  now: Date;
}) {
  // A booking PI statement carries a copy of the booking's payment. Count the
  // booking's own row only.
  const mirrored = new Set(input.bookingPayments.map((p) => bookingPaymentMarker(p.id)));
  const statementPayments = input.statementPayments.filter(
    (p) => !p.payment_reference || !mirrored.has(p.payment_reference)
  );

  const receipts = [
    ...input.bookingPayments.map((p) => ({ amount: Number(p.amount || 0), at: p.created_at, source: "bookings" as const })),
    ...statementPayments.map((p) => ({
      amount: Number(p.amount || 0),
      at: p.payment_date,
      source: p.source === "contract" ? ("contracts" as const) : ("proposals" as const),
    })),
    ...input.contractPayments.map((p) => ({ amount: Number(p.amount || 0), at: p.payment_date, source: "contracts" as const })),
  ].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());

  const total = receipts.reduce((s, r) => s + r.amount, 0);
  const bySource = { bookings: 0, contracts: 0, proposals: 0 };
  const byMonth = new Map<string, number>();
  for (const r of receipts) {
    bySource[r.source] += r.amount;
    const key = istMonthKey(r.at);
    byMonth.set(key, (byMonth.get(key) || 0) + r.amount);
  }

  const firstAt = receipts.length > 0 ? new Date(receipts[0].at).toISOString() : null;
  const lastAt = receipts.length > 0 ? new Date(receipts[receipts.length - 1].at).toISOString() : null;
  const start = input.fromDate?.slice(0, 7) ?? (firstAt ? istMonthKey(firstAt) : null);
  const monthly = start
    ? monthRange(start, istMonthKey(input.now.toISOString())).map((month) => ({
        month,
        amount: round(byMonth.get(month) || 0),
      }))
    : [];

  return {
    total_revenue: round(total),
    transaction_count: receipts.length,
    avg_transaction: receipts.length > 0 ? round(total / receipts.length) : 0,
    first_paid_at: firstAt,
    last_paid_at: lastAt,
    by_source: {
      bookings: round(bySource.bookings),
      contracts: round(bySource.contracts),
      proposals: round(bySource.proposals),
    },
    monthly,
  };
}
