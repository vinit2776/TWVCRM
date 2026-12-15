import { describe, expect, it } from "vitest";
import {
  aggregatorForPhone, aggregatorPiDueDate, asBuyer, attendeeExtrasDue, canDeferBooking, minutesPastEnd, paidByPayer, parseUnpaidExtras, payerShares, shareSettled,
} from "@/lib/aggregator-booking";
import { createBookingSchema } from "@/lib/validations";

// Room 1,200 + GST 216, plus a projector at 200 + GST 36 added during the event.
const booking = { total_amount: 1200, total_amount_with_gst: 1652 };
const addons = [{ total_with_gst: 236 }];

describe("payerShares", () => {
  it("bills the aggregator the room only", () => {
    expect(payerShares(booking, addons)).toEqual({ aggregator: 1416, customer: 236 });
  });
  it("gives the aggregator the whole total without extras", () => {
    expect(payerShares({ total_amount: 1200, total_amount_with_gst: 1416 }, [])).toEqual({ aggregator: 1416, customer: 0 });
  });
});

describe("extras never change the room bill", () => {
  // Room 500 + GST 90; the stored total is rounded across room and extras.
  const room = { total_amount: 500, gst_amount: 90 };
  it.each([11.8, 23.6, 318.6, 11.5])("keeps the room at 590 with %s of extras", (extra) => {
    const total = Math.round(590 + extra);
    expect(payerShares({ ...room, total_amount_with_gst: total }, [{ total_with_gst: extra }]))
      .toEqual({ aggregator: 590, customer: extra });
  });
});

describe("two payers never mix", () => {
  const payments = [
    { amount: 236, status: "verified", payer: "customer", payment_mode: "cash" },
    { amount: 1416, status: "verified", payer: "aggregator", payment_mode: "upi" },
  ];
  it("keeps each payer's money apart", () => {
    expect(paidByPayer(payments, "aggregator")).toBe(1416);
    expect(paidByPayer(payments, "customer")).toBe(236);
  });
  it("an aggregator payment does not clear the attendee's extras", () => {
    expect(attendeeExtrasDue(booking, addons, [payments[1]])).toBe(236);
    expect(attendeeExtrasDue(booking, addons, payments)).toBe(0);
  });
  it("counts the attendee's reported UPI as claimed", () => {
    expect(attendeeExtrasDue(booking, addons, [{ amount: 236, status: "pending", payment_mode: "upi" }])).toBe(0);
  });
  it("forgives rounding on the room but not on a small extra", () => {
    expect(shareSettled(1416, 1400, "aggregator")).toBe(true);
    expect(shareSettled(20, 12, "customer")).toBe(false);
    expect(shareSettled(0, 0, "customer")).toBe(false);
  });
});

describe("asBuyer", () => {
  const row = {
    booking_aggregator_id: "a1", total_amount: 1200, gst_amount: 216, total_amount_with_gst: 1652,
    guest_name: "Priya", guest_company: null, guest_email: null, booking_addons: addons, lead: null,
    booking_aggregator: { company_name: "Example Pvt Ltd", billing_email: "a@example.com", gst_number: "33ABCDE1234F1Z5" },
  };
  it("invoices the aggregator under its own name and GSTIN, with no extras or attendee", () => {
    const view = asBuyer<Record<string, unknown>>(row, "aggregator") as unknown as {
      total_amount_with_gst: number; booking_addons: unknown[]; guest_name: string | null; lead: { company: string; gst_number: string };
    };
    expect(view.total_amount_with_gst).toBe(1416);
    expect(view.booking_addons).toEqual([]);
    expect(view.guest_name).toBeNull();
    expect(view.lead).toMatchObject({ company: "Example Pvt Ltd", gst_number: "33ABCDE1234F1Z5" });
  });
  it("invoices the attendee for the extras only", () => {
    const view = asBuyer<Record<string, unknown>>(row, "customer") as unknown as { total_amount_with_gst: number; total_amount: number; guest_name: string };
    expect(view).toMatchObject({ total_amount_with_gst: 236, total_amount: 0, guest_name: "Priya" });
  });
  it("leaves an ordinary booking alone", () => {
    const plain = { booking_aggregator_id: null, total_amount_with_gst: 100 };
    expect(asBuyer(plain, "customer")).toBe(plain);
  });
});

describe("canDeferBooking", () => {
  it("refuses a time credit on an aggregator booking", () => {
    expect(canDeferBooking({ booking_aggregator_id: "a1" })).toBe(false);
  });
  it("allows it on an ordinary booking", () => {
    expect(canDeferBooking({ booking_aggregator_id: null })).toBe(true);
  });
});

describe("aggregatorForPhone", () => {
  const list = [{ contact_mobile: "+91 90000 00001" }];
  it("matches ignoring country code and spaces", () => {
    expect(aggregatorForPhone("9000000001", list)).toBe(list[0]);
    expect(aggregatorForPhone("90000", list)).toBeNull();
  });
});

describe("aggregatorPiDueDate", () => {
  it("counts days from today in India", () => {
    expect(aggregatorPiDueDate(7, new Date("2026-12-11T20:00:00Z"))).toBe("2026-12-19");
  });
});

describe("booking an aggregator guest", () => {
  const base = {
    space_id: "11111111-1111-4111-8111-111111111111", booking_date: "2026-12-12", start_time: "10:00", end_time: "12:00",
    customer_type: "walk_in", booker_phone: "9000000001",
    booking_aggregator_id: "22222222-2222-4222-8222-222222222222",
    guest_name: "Priya Sample", guest_phone: "9000000002", aggregator_booking_id: "EA-1",
  };
  it("accepts a complete one", () => {
    expect(createBookingSchema.safeParse(base).success).toBe(true);
  });
  it.each([["guest_name"], ["guest_phone"], ["aggregator_booking_id"]])("requires %s", (field) => {
    expect(createBookingSchema.safeParse({ ...base, [field]: "" }).success).toBe(false);
  });
});

describe("extras at checkout", () => {
  it("takes waived money off what is owed", () => {
    expect(attendeeExtrasDue(booking, addons, [], 100)).toBe(136);
    expect(attendeeExtrasDue(booking, addons, [], 236)).toBe(0);
  });
  it("needs a known reason and a real note to leave unpaid", () => {
    expect(parseUnpaidExtras({ reason: "left", note: "Ran for the train" })).toEqual({ reason: "Attendee left before paying", note: "Ran for the train" });
    expect(parseUnpaidExtras({ reason: "left", note: "short" })).toBeNull();
    expect(parseUnpaidExtras({ reason: "nope", note: "Ran for the train" })).toBeNull();
    expect(parseUnpaidExtras(undefined)).toBeNull();
  });
  it("measures late time on the IST clock, across midnight", () => {
    expect(minutesPastEnd("2026-12-10", "14:00:00", new Date("2026-12-10T10:30:00Z"))).toBe(120);
    expect(minutesPastEnd("2026-12-10", "14:00", new Date("2026-12-11T08:30:00Z"))).toBe(1440);
    expect(minutesPastEnd("2026-12-10", "14:00", new Date("2026-12-10T08:00:00Z"))).toBe(-30);
  });
});
