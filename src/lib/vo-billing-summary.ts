/**
 * The aggregator billing summary: tiles, ageing, credit position and grouped
 * reminder history. Pure module; the route loads the rows.
 *
 * Ageing counts only invoices the aggregator has been sent and still owes,
 * bucketed by DUE date (the statement of account ages from the invoice date;
 * the two views are labelled differently on screen). The credit limit is
 * advisory: it warns, it never blocks.
 */
import { totalsFor, type VoInvoiceState, type VoInvoiceTotals } from "@/lib/vo-invoice-status";

export const AGEING_BUCKET_KEYS = ["not_yet_due", "days_1_30", "days_31_60", "over_60", "no_due_date"] as const;
export type AgeingBucketKey = (typeof AGEING_BUCKET_KEYS)[number];

export const AGEING_BUCKET_LABELS: Record<AgeingBucketKey, string> = {
  not_yet_due: "Not yet due",
  days_1_30: "1-30 days overdue",
  days_31_60: "31-60 days overdue",
  over_60: "Over 60 days overdue",
  no_due_date: "No due date",
};

export interface SummaryInvoice {
  id: string;
  statement_number: string | null;
  due_date: string | null;
  on_hold: boolean;
  state: VoInvoiceState;
}

export interface AgeingBucket {
  key: AgeingBucketKey;
  label: string;
  count: number;
  amount: number;
}

export interface CreditPosition {
  limit: number;
  outstanding: number;
  /** Outstanding as a percentage of the limit (may exceed 100). */
  percent: number;
  /** Warning only: nothing is refused when this is true. */
  overLimit: boolean;
}

export interface BillingSummary {
  tiles: VoInvoiceTotals & {
    overdue: number;
    unsentCount: number;
    unsentAmount: number;
    writtenOff: number;
  };
  ageing: AgeingBucket[];
  credit: CreditPosition | null;
  /** Invoices accounts put on hold, and sent-but-unpaid ones the aggregator may not have. */
  hold: { onHoldInvoices: number; unsentInvoices: number };
}

const MS_DAY = 86_400_000;
const daysBetween = (fromYmd: string, toYmd: string) =>
  Math.floor((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / MS_DAY);

export function ageingBucketFor(due: string | null, today: string): AgeingBucketKey {
  if (!due) return "no_due_date";
  const d = daysBetween(due, today);
  if (d <= 0) return "not_yet_due";
  if (d <= 30) return "days_1_30";
  if (d <= 60) return "days_31_60";
  return "over_60";
}

export function buildBillingSummary(
  invoices: readonly SummaryInvoice[],
  opts: { today: string; creditLimit: number | null | undefined }
): BillingSummary {
  const states = invoices.map((i) => i.state);
  const totals = totalsFor(states);

  const buckets = new Map<AgeingBucketKey, AgeingBucket>(
    AGEING_BUCKET_KEYS.map((key) => [key, { key, label: AGEING_BUCKET_LABELS[key], count: 0, amount: 0 }])
  );
  for (const i of invoices) {
    if (i.state.status !== "unpaid" && i.state.status !== "partial" && i.state.status !== "overdue") continue;
    const b = buckets.get(ageingBucketFor(i.due_date, opts.today))!;
    b.count += 1;
    b.amount += i.state.balance;
  }

  const unsent = states.filter((s) => s.status === "unsent");
  const limit = opts.creditLimit != null && Number(opts.creditLimit) > 0 ? Number(opts.creditLimit) : null;
  return {
    tiles: {
      ...totals,
      overdue: states.filter((s) => s.status === "overdue" || (s.overdue && s.status === "partial")).reduce((a, s) => a + s.balance, 0),
      unsentCount: unsent.length,
      unsentAmount: unsent.reduce((a, s) => a + s.balance, 0),
      writtenOff: states.filter((s) => s.status === "written_off").reduce((a, s) => a + Math.max(0, s.billed - s.cash - s.tds), 0),
    },
    ageing: AGEING_BUCKET_KEYS.map((k) => buckets.get(k)!),
    credit: limit
      ? { limit, outstanding: totals.outstanding, percent: Math.round((totals.outstanding / limit) * 100), overLimit: totals.outstanding > limit }
      : null,
    hold: {
      onHoldInvoices: invoices.filter((i) => i.on_hold && i.state.balance > 0 && i.state.status !== "cancelled" && i.state.status !== "written_off").length,
      unsentInvoices: unsent.length,
    },
  };
}

export interface ReminderSendRow {
  billing_statement_id: string;
  stage_label: string;
  channel: string;
  recipient: string;
  status: string;
  error: string | null;
  triggered_by: string;
  sent_at: string;
}

export interface ReminderHistoryGroup {
  sent_at: string;
  stage_label: string;
  channel: string;
  recipient: string;
  status: string;
  error: string | null;
  triggered_by: string;
  invoices: string[];
}

/**
 * One combined email writes one row per invoice. Rows with the same stage,
 * channel, recipient, outcome and send minute are one reminder to the person
 * reading the history.
 */
export function groupReminderHistory(
  rows: readonly ReminderSendRow[],
  numberById: ReadonlyMap<string, string | null>
): ReminderHistoryGroup[] {
  const groups = new Map<string, ReminderHistoryGroup>();
  for (const r of rows) {
    const key = [r.sent_at.slice(0, 16), r.stage_label, r.channel, r.recipient, r.status, r.triggered_by].join("|");
    const label = numberById.get(r.billing_statement_id) ?? r.billing_statement_id;
    const g = groups.get(key);
    if (g) {
      if (!g.invoices.includes(label)) g.invoices.push(label);
    } else {
      groups.set(key, {
        sent_at: r.sent_at, stage_label: r.stage_label, channel: r.channel, recipient: r.recipient,
        status: r.status, error: r.error, triggered_by: r.triggered_by, invoices: [label],
      });
    }
  }
  return [...groups.values()].sort((a, b) => b.sent_at.localeCompare(a.sent_at));
}
