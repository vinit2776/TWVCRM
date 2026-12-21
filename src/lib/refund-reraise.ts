/**
 * Rules for raising a cancellation refund again after an earlier request
 * was rejected (POST /api/bookings/[id]/refund-request). Pure, so it can be
 * tested without a database.
 *
 * - Only a cancelled booking.
 * - Not while another request is still live (pending approval or approved
 *   and awaiting the refund).
 * - At most what was collected, less anything already refunded.
 */

export const LIVE_REFUND_REQUEST_STATUSES = ["pending_approval", "approved"] as const;

export interface RefundReraiseInput {
  bookingStatus: string;
  collected: number;
  requests: Array<{ status: string; amount_requested: number | string }>;
}

export type RefundReraiseCheck =
  | { ok: true; refundable: number }
  | { ok: false; error: string; status: number };

const round2 = (n: number) => Math.round(n * 100) / 100;

export function checkRefundReraise(input: RefundReraiseInput): RefundReraiseCheck {
  if (input.bookingStatus !== "cancelled") {
    return { ok: false, status: 400, error: "A refund can only be raised again on a cancelled booking." };
  }
  if (input.requests.some((r) => (LIVE_REFUND_REQUEST_STATUSES as readonly string[]).includes(r.status))) {
    return {
      ok: false,
      status: 409,
      error: "This booking already has a refund request waiting for approval or for the refund to be paid. Finish that one first.",
    };
  }
  const refunded = input.requests
    .filter((r) => r.status === "processed")
    .reduce((s, r) => s + Number(r.amount_requested || 0), 0);
  const refundable = round2(Math.max(0, input.collected - refunded));
  if (refundable <= 0) {
    return {
      ok: false,
      status: 400,
      error: input.collected > 0
        ? "Everything collected on this booking has already been refunded."
        : "No verified payment was collected on this booking, so there is nothing to refund.",
    };
  }
  return { ok: true, refundable };
}

/** Amount must be above zero and not more than what can still be refunded. */
export function refundAmountError(amount: number, refundable: number): string | null {
  if (!Number.isFinite(amount) || amount <= 0 || amount > refundable + 0.01) {
    return `Refund amount must be between ₹0 and ₹${refundable.toFixed(2)}`;
  }
  return null;
}
