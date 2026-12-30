/**
 * Bookings from an earlier day that are still open. They stay "pending" until
 * closed out (or checked out), and a booking is only invoiced once that happens.
 * Used by the Bookings page list and the daily in-app reminder.
 */
import { closeOutDecision, daysPastBooking, istDate } from "@/lib/process-registry";
import { BOOKING_PAYMENT_STATUS_LABELS } from "@/lib/constants";

export const OPEN_BOOKING_STATUSES = ["confirmed", "checked_in"] as const;

export interface OpenBooking {
  id: string;
  booking_number: string | null;
  booking_date: string;
  status: string;
  customer_type: string;
  payment_status: string;
  total_amount: number | null;
  total_amount_with_gst: number | null;
  created_by: string | null;
}

export type PendingBooking<T extends OpenBooking = OpenBooking> = T & {
  days_late: number;
  amount: number;
  /** False when Close out is not open yet (checked in yesterday) or not offered (contract holder). */
  can_close_out: boolean;
};

export function paymentLabel(status: string): string {
  return (BOOKING_PAYMENT_STATUS_LABELS as Record<string, string>)[status] ?? status.replace(/_/g, " ");
}

/** Past-dated open bookings, paid ones first (they are waiting to be invoiced), then oldest first. */
export function pendingBookings<T extends OpenBooking>(rows: T[], now: Date): PendingBooking<T>[] {
  const today = istDate(now);
  return rows
    .filter((b) => (OPEN_BOOKING_STATUSES as readonly string[]).includes(b.status) && b.booking_date < today)
    .map((b) => ({
      ...b,
      days_late: daysPastBooking(b.booking_date, now),
      amount: Number(b.total_amount_with_gst || b.total_amount) || 0,
      can_close_out: closeOutDecision(b, now).allowed,
    }))
    .sort(
      (a, b) =>
        Number(b.payment_status === "paid") - Number(a.payment_status === "paid") ||
        a.booking_date.localeCompare(b.booking_date),
    );
}

export interface Reminder {
  userId: string;
  title: string;
  body: string;
}

function describe(list: PendingBooking[]): string {
  const paid = list.filter((b) => b.payment_status === "paid").length;
  const names = list.slice(0, 3).map((b) => b.booking_number ?? "booking").join(", ");
  const more = list.length > 3 ? ` +${list.length - 3} more` : "";
  const invoice = paid ? ` ${paid} paid and waiting to be invoiced.` : "";
  return `${names}${more}.${invoice}`;
}

const plural = (n: number) => `${n} booking${n === 1 ? "" : "s"}`;

/**
 * One notification per person per day. The person who booked gets their own
 * list; managers get a single total once anything is two or more days late.
 */
export function buildReminders(
  pending: PendingBooking[],
  opts: { activeUserIds: Set<string>; managerIds: string[]; today: string },
): Reminder[] {
  const mine = new Map<string, PendingBooking[]>();
  for (const b of pending) {
    if (!b.created_by || !opts.activeUserIds.has(b.created_by)) continue;
    mine.set(b.created_by, [...(mine.get(b.created_by) ?? []), b]);
  }
  const reminders: Reminder[] = [...mine].map(([userId, list]) => ({
    userId,
    title: `${plural(list.length)} of yours pending close-out (${opts.today})`,
    body: describe(list),
  }));

  const late = pending.filter((b) => b.days_late >= 2);
  if (late.length > 0) {
    for (const userId of opts.managerIds) {
      reminders.push({
        userId,
        title: `Team: ${plural(late.length)} pending close-out (${opts.today})`,
        body: describe(late),
      });
    }
  }
  return reminders;
}
