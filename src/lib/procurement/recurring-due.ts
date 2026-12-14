const CYCLE_MONTHS: Record<string, number> = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 };

/** Calendar month in India time as a month count, so month gaps are plain subtraction. */
function monthIndex(date: string | Date): number {
  if (typeof date === "string") {
    const [y, m] = date.slice(0, 7).split("-").map(Number);
    return y * 12 + (m - 1);
  }
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.getUTCFullYear() * 12 + ist.getUTCMonth();
}

export type DueState = "received" | "due";

/**
 * A recurring account is expected once per billing cycle. It counts as received while
 * its latest bill falls inside the current cycle window, and as due once that window has passed.
 */
export function dueState(input: { lastInvoiceDate: string | null; billingCycle: string | null | undefined; now?: Date }): DueState {
  if (!input.lastInvoiceDate) return "due";
  const span = CYCLE_MONTHS[input.billingCycle ?? "monthly"] ?? 1;
  const gap = monthIndex(input.now ?? new Date()) - monthIndex(input.lastInvoiceDate);
  return gap < span ? "received" : "due";
}

export interface RecurringAccountRow {
  rule_id: string;
  vendor_id: string;
  vendor_name: string;
  account_id: string;
  account_label: string;
  account_number: string;
  billing_cycle: string;
  last_invoice_date: string | null;
  last_amount: number | null;
  state: DueState;
  /** The limits a bill must stay within to skip approval, and the bill that set the account up. */
  expected_amount?: number;
  tolerance_percent?: number;
  max_auto_approve_amount?: number;
  anchor_bill_id?: string | null;
}

/** Due accounts first, then by vendor, so what still needs a bill is at the top. */
export function sortRecurringRows<T extends Pick<RecurringAccountRow, "state" | "vendor_name" | "account_label">>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    if (a.state !== b.state) return a.state === "due" ? -1 : 1;
    return `${a.vendor_name} ${a.account_label}`.localeCompare(`${b.vendor_name} ${b.account_label}`);
  });
}

/** Link that opens the new-bill form with the vendor and account already chosen. */
export function recordBillHref(row: Pick<RecurringAccountRow, "vendor_id" | "account_id">): string {
  return `/procurement/bills/new?vendor_id=${row.vendor_id}&account_id=${row.account_id}`;
}
