/**
 * Pure rules for aggregator bookings — no Supabase, so they unit test.
 *
 * One booking, two payers: the aggregator owes the room charge and gets the
 * proforma; the attendee owes extras added to the booking and pays on site.
 * Nothing about the extras is ever shown to the aggregator.
 */

import { bookingPaymentTolerance, roundToRupee } from "@/lib/booking-payment-rules";

export const AGGREGATOR_PI_CREATED_VIA = "booking_aggregator_pi";

/** True for either kind of booking proforma: the walk-in's own, or an aggregator's. */
export const isBookingProforma = (createdVia: string | null | undefined) =>
  createdVia === "booking_pi" || createdVia === AGGREGATOR_PI_CREATED_VIA;

/** Who may add, edit or deactivate a booking aggregator. */
export const BOOKING_AGGREGATOR_MANAGE_ROLES = ["admin", "manager", "sales_rep", "coordinator"] as const;
/** Who may lower the price, make free, cancel after check-in or change who pays. */
export const AGGREGATOR_OVERRIDE_ROLES = ["admin", "manager"] as const;

export const canOverrideAggregator = (role: string | null | undefined) =>
  (AGGREGATOR_OVERRIDE_ROLES as readonly string[]).includes(role ?? "");

export const AGGREGATOR_PRICE_MESSAGE =
  "Only an admin or manager can lower the price of a booking billed to a booking aggregator.";

export const AGGREGATOR_DEFER_MESSAGE =
  "Defer isn't available on a booking aggregator booking: the aggregator pays for the booked hours. Use Check Out instead.";

/**
 * Unused hours never become a time credit on an aggregator booking. The booker
 * phone on it is the aggregator's, and the attendee didn't pay for the room.
 */
export const canDeferBooking = (booking: { booking_aggregator_id?: string | null }) =>
  !booking.booking_aggregator_id;

export type Payer = "customer" | "aggregator";

export interface BookingAggregator {
  id: string;
  name: string;
  company_name: string;
  billing_email: string;
  contact_mobile: string;
  gst_number: string | null;
  billing_address: string;
  billing_state: string;
  payment_due_days: number;
  is_active: boolean;
}

const n = (v: number | string | null | undefined) => Number(v) || 0;
const round2 = (v: number) => Math.round(v * 100) / 100;

export interface SplittableBooking {
  total_amount: number | string;
  total_amount_with_gst?: number | string | null;
  /** GST on the room alone; extras carry their own on their lines. */
  gst_amount?: number | string | null;
}

/**
 * The attendee owes the extras; the aggregator owes the room. With extras on
 * the booking the room is taken from its own figures, not as "total less
 * extras": the stored total is rounded to a rupee across both, which would put
 * the extras' paise on the aggregator's bill.
 */
export function payerShares(
  booking: SplittableBooking,
  addons: { total_with_gst?: number | string | null }[],
): { aggregator: number; customer: number } {
  const total = n(booking.total_amount_with_gst) || n(booking.total_amount);
  const customer = round2(addons.reduce((s, a) => s + n(a.total_with_gst), 0));
  if (customer <= 0) return { aggregator: round2(total), customer };
  const room = booking.gst_amount != null
    ? n(booking.total_amount) + n(booking.gst_amount)
    : total - customer;
  return { aggregator: roundToRupee(Math.max(0, room)), customer };
}

export function paidByPayer(
  payments: { amount: number | string; status: string; payer?: string | null }[],
  payer: Payer,
): number {
  return round2(
    payments
      .filter((p) => p.status === "verified" && (p.payer ?? "customer") === payer)
      .reduce((s, p) => s + n(p.amount), 0),
  );
}

/**
 * Whether a share is fully paid. The aggregator gets the usual rounding
 * allowance; extras are small, so only paise are forgiven.
 */
export function shareSettled(share: number, paid: number, payer: Payer): boolean {
  if (share <= 0) return false;
  const allowance = payer === "aggregator" ? bookingPaymentTolerance(share) : 0.5;
  return paid >= share - allowance;
}

/** What the attendee still owes for extras, counting UPI waiting on accounts and any waive off. */
export function attendeeExtrasDue(
  booking: SplittableBooking,
  addons: { total_with_gst?: number | string | null }[],
  payments: { amount: number | string; status: string; payment_mode?: string; payer?: string | null }[],
  waived = 0,
): number {
  const { customer } = payerShares(booking, addons);
  const claimed = payments
    .filter((p) => (p.payer ?? "customer") === "customer")
    .filter((p) => p.status === "verified" || (p.status === "pending" && p.payment_mode === "upi"))
    .reduce((s, p) => s + n(p.amount), 0);
  return Math.max(0, round2(customer - claimed - waived));
}

/** Extras count as settled within this much: only paise are forgiven. */
export const EXTRAS_SETTLED_ALLOWANCE = 0.5;

/** Why someone checked out an attendee who still owed for extras. */
export const UNPAID_EXTRAS_REASONS = [
  { value: "left", label: "Attendee left before paying" },
  { value: "pay_later", label: "Attendee promised to pay later" },
  { value: "disputed", label: "Attendee disputes the charge" },
  { value: "payment_failed", label: "Payment would not go through" },
  { value: "other", label: "Another reason" },
] as const;
export const UNPAID_NOTE_MIN = 10;
export const WAIVE_REASON_MIN = 10;

/** What is recorded about a booking whose extras were not paid at checkout. */
export interface ExtraDues {
  unpaid_reason: string | null;
  unpaid_at: string | null;
  waive_requested_reason: string | null;
  waived_amount: number | string;
  waived_reason: string | null;
  waived_at: string | null;
}

export interface UnpaidExtras { reason: string; note: string }

/** The reason sent with a checkout that leaves extras unpaid, or null if it is not good enough. */
export function parseUnpaidExtras(input: unknown): UnpaidExtras | null {
  const { reason, note } = (input ?? {}) as { reason?: unknown; note?: unknown };
  const known = UNPAID_EXTRAS_REASONS.find((r) => r.value === reason);
  const text = typeof note === "string" ? note.trim() : "";
  return known && text.length >= UNPAID_NOTE_MIN ? { reason: known.label, note: text } : null;
}

/** Minutes past the booked end, on the IST clock. Negative while still inside the slot. */
export function minutesPastEnd(bookingDate: string, endTime: string, now: Date = new Date()): number {
  const end = Date.parse(`${bookingDate}T${endTime.slice(0, 5)}:00+05:30`);
  return Number.isNaN(end) ? 0 : Math.floor((now.getTime() - end) / 60000);
}

const digits = (phone: string) => phone.replace(/\D/g, "").slice(-10);

/** Finds the aggregator whose contact number this is, ignoring +91 and spacing. */
export function aggregatorForPhone<T extends { contact_mobile: string }>(phone: string, list: T[]): T | null {
  const wanted = digits(phone);
  if (wanted.length < 10) return null;
  return list.find((a) => digits(a.contact_mobile) === wanted) ?? null;
}

/** YYYY-MM-DD in IST. */
export function aggregatorPiDueDate(dueDays: number, now: Date = new Date()): string {
  const d = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  d.setUTCDate(d.getUTCDate() + dueDays);
  return d.toISOString().slice(0, 10);
}

/** What the tax invoice screens select to work out who the buyer is. */
export const BUYER_VIEW_COLUMNS =
  "booking_aggregator_id, booking_aggregator:booking_aggregators!bookings_booking_aggregator_id_fkey(company_name, billing_email, contact_mobile, gst_number, billing_address, billing_state)";

/**
 * A booking as one of its two buyers sees it, in the shape the tax invoice
 * screens already read: the aggregator buys the room under its own name and
 * GSTIN, the attendee buys only the extras. Ordinary bookings pass unchanged.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rewrites whichever booking columns the caller selected
export function asBuyer<T extends Record<string, any> | null | undefined>(booking: T, payer: string | null | undefined): T {
  if (!booking?.booking_aggregator_id) return booking;
  const addons: { total_with_gst?: number | string | null; gst_task_id?: string | null }[] = booking.booking_addons ?? [];
  const shares = payerShares(booking as unknown as SplittableBooking, addons);
  if (payer === "aggregator") {
    const a = booking.booking_aggregator;
    return {
      ...booking,
      total_amount_with_gst: shares.aggregator,
      booking_addons: [],
      guest_name: null,
      guest_phone: null,
      guest_email: a?.billing_email ?? null,
      guest_company: a?.company_name ?? null,
      lead: {
        id: null, first_name: null, last_name: null,
        company: a?.company_name ?? null,
        email: a?.billing_email ?? null,
        phone: a?.contact_mobile ?? null,
        mobile: a?.contact_mobile ?? null,
        gst_number: a?.gst_number ?? null,
        id_proof_path: null, billing_emails: null,
        street: a?.billing_address ?? null, city: null, state: a?.billing_state ?? null, zip_code: null,
      },
    };
  }
  return { ...booking, total_amount: 0, gst_amount: 0, total_amount_with_gst: shares.customer, lead: null };
}
