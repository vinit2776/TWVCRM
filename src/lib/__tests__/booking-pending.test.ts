import { describe, expect, it } from "vitest";
import { buildReminders, pendingBookings, type OpenBooking } from "@/lib/booking-pending";

const NOW = new Date("2026-12-30T06:00:00Z"); // 11:30 am IST

function booking(over: Partial<OpenBooking>): OpenBooking {
  return {
    id: "b", booking_number: "TWV-B-0001", booking_date: "2026-12-23", status: "checked_in",
    customer_type: "walk_in", payment_status: "paid", total_amount: 2000, total_amount_with_gst: 2360,
    created_by: "u1", ...over,
  };
}

describe("pendingBookings", () => {
  it("lists only past bookings that are still open, paid first then oldest", () => {
    const out = pendingBookings(
      [
        booking({ id: "today", booking_date: "2026-12-30" }),
        booking({ id: "done", status: "checked_out" }),
        booking({ id: "unpaid-old", booking_date: "2026-12-01", payment_status: "pending" }),
        booking({ id: "paid-new", booking_date: "2026-12-23" }),
        booking({ id: "paid-old", booking_date: "2026-12-10", status: "confirmed" }),
      ],
      NOW,
    );
    expect(out.map((b) => b.id)).toEqual(["paid-old", "paid-new", "unpaid-old"]);
    expect(out[1]).toMatchObject({ days_late: 7, amount: 2360, can_close_out: true });
  });

  it("keeps a session checked in yesterday, without Close out", () => {
    const [b] = pendingBookings([booking({ booking_date: "2026-12-29" })], NOW);
    expect(b.can_close_out).toBe(false);
  });
});

describe("buildReminders", () => {
  const pending = pendingBookings(
    [booking({ id: "a" }), booking({ id: "b", booking_date: "2026-12-29", created_by: "gone" })],
    NOW,
  );
  const opts = { activeUserIds: new Set(["u1", "m1"]), managerIds: ["m1"], today: "2026-12-30" };

  it("sends the booker their own list and managers a total of those 2+ days late", () => {
    const out = buildReminders(pending, opts);
    expect(out.map((r) => [r.userId, r.title])).toEqual([
      ["u1", "1 booking of yours pending close-out (2026-12-30)"],
      ["m1", "Team: 1 booking pending close-out (2026-12-30)"],
    ]);
    expect(out[0].body).toContain("1 paid and waiting to be invoiced");
  });

  it("tells managers nothing while everything is only a day late", () => {
    const out = buildReminders(pendingBookings([booking({ booking_date: "2026-12-29" })], NOW), opts);
    expect(out.map((r) => r.userId)).toEqual(["u1"]);
  });
});
