/**
 * Pure rules for aggregator bookings — no Supabase, so they unit test.
 *
 * One booking, two payers: the aggregator owes the room charge and gets the
 * proforma; the attendee owes extras added to the booking and pays on site.
 * Nothing about the extras is ever shown to the aggregator.
 */

import { bookingPaymentTolerance } from "@/lib/booking-payment-rules";

export const AGGREGATOR_PI_CREATED_VIA = "booking_aggregator_pi";

/** True for either kind of booking proforma: the walk-in's own, or an aggregator's. */
export const isBookingProforma = (createdVia: string | null | undefined) =>
  createdVia === "booking_pi" || createdVia === AGGREGATOR_PI_CREATED_VIA;

/** Who may add, edit or deactivate a booking aggregator. */
export const BOOKING_AGGREGATOR_ADMIN_ROLES = ["admin"] as const;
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
}

/**
 * The attendee owes the extras; the aggregator owes the rest of the stored
 * total, so the rupee rounding stays with the aggregator and the two shares
 * always add up to the booking.
 */
export function payerShares(
  booking: SplittableBooking,
  addons: { total_with_gst?: number | string | null }[],
): { aggregator: number; customer: number } {
  const total = n(booking.total_amount_with_gst) || n(booking.total_amount);
  const customer = round2(addons.reduce((s, a) => s + n(a.total_with_gst), 0));
  return { aggregator: round2(Math.max(0, total - customer)), customer };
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

/** What the attendee still owes for extras, counting UPI waiting on accounts. */
export function attendeeExtrasDue(
  booking: SplittableBooking,
  addons: { total_with_gst?: number | string | null }[],
  payments: { amount: number | string; status: string; payment_mode?: string; payer?: string | null }[],
): number {
  const { customer } = payerShares(booking, addons);
  const claimed = payments
    .filter((p) => (p.payer ?? "customer") === "customer")
    .filter((p) => p.status === "verified" || (p.status === "pending" && p.payment_mode === "upi"))
    .reduce((s, p) => s + n(p.amount), 0);
  return Math.max(0, round2(customer - claimed));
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
