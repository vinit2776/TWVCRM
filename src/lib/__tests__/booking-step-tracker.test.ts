import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BookingStepTracker } from "@/components/bookings/booking-step-tracker";
import type { Booking } from "@/types";

function render(booking: Partial<Booking>) {
  return renderToStaticMarkup(
    createElement(BookingStepTracker, {
      booking: { payment_status: "paid", customer_type: "walk_in", total_amount: 100, ...booking } as Booking,
      payments: [],
    }),
  );
}

describe("BookingStepTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T10:00:00+05:30"));
  });
  afterEach(() => vi.useRealTimers());

  it("ends in Check out on the day", () => {
    const html = render({ status: "checked_in", booking_date: "2026-12-31" });
    expect(html).toContain("Check out");
    expect(html).not.toContain("Close out");
  });

  it("ends in Close out once the day has passed", () => {
    const html = render({ status: "checked_in", booking_date: "2026-12-23" });
    expect(html).toContain("Close out");
    expect(html).not.toContain("Check out");
  });

  it("drops Check in on a past booking that never checked in", () => {
    const html = render({ status: "confirmed", booking_date: "2026-12-23" });
    expect(html).toContain("Close out");
    expect(html).not.toContain("Check in");
  });

  it("keeps Check out for a contract booking, which cannot be closed out", () => {
    const html = render({ status: "checked_in", booking_date: "2026-12-23", customer_type: "contract_holder" });
    expect(html).toContain("Check out");
  });

  it("keeps Check out on a finished booking", () => {
    const html = render({ status: "checked_out", booking_date: "2026-12-23" });
    expect(html).toContain("Check out");
  });
});
