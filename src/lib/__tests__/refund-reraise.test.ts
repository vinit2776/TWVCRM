import { describe, it, expect } from "vitest";
import { checkRefundReraise, refundAmountError } from "@/lib/refund-reraise";

describe("checkRefundReraise", () => {
  it("allows a cancelled booking whose only request was rejected", () => {
    const r = checkRefundReraise({
      bookingStatus: "cancelled",
      collected: 1180,
      requests: [{ status: "rejected", amount_requested: 1180 }],
    });
    expect(r).toEqual({ ok: true, refundable: 1180 });
  });

  it("refuses a booking that is not cancelled", () => {
    const r = checkRefundReraise({ bookingStatus: "confirmed", collected: 500, requests: [] });
    expect(r.ok).toBe(false);
  });

  it("refuses while a request is pending or approved", () => {
    for (const status of ["pending_approval", "approved"]) {
      const r = checkRefundReraise({
        bookingStatus: "cancelled",
        collected: 500,
        requests: [{ status: "rejected", amount_requested: 500 }, { status, amount_requested: 200 }],
      });
      expect(r).toMatchObject({ ok: false, status: 409 });
    }
  });

  it("caps at what is left after processed refunds", () => {
    const r = checkRefundReraise({
      bookingStatus: "cancelled",
      collected: 1000,
      requests: [{ status: "processed", amount_requested: 400 }, { status: "rejected", amount_requested: 600 }],
    });
    expect(r).toEqual({ ok: true, refundable: 600 });
  });

  it("refuses when everything is already refunded or nothing was collected", () => {
    expect(checkRefundReraise({
      bookingStatus: "cancelled", collected: 400, requests: [{ status: "processed", amount_requested: 400 }],
    }).ok).toBe(false);
    expect(checkRefundReraise({ bookingStatus: "cancelled", collected: 0, requests: [] }).ok).toBe(false);
  });
});

describe("refundAmountError", () => {
  it("accepts amounts within range", () => {
    expect(refundAmountError(600, 600)).toBeNull();
    expect(refundAmountError(1, 600)).toBeNull();
  });
  it("rejects zero, negative and over-cap amounts", () => {
    expect(refundAmountError(0, 600)).not.toBeNull();
    expect(refundAmountError(-5, 600)).not.toBeNull();
    expect(refundAmountError(600.5, 600)).not.toBeNull();
  });
});
