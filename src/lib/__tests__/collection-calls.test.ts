import { describe, expect, it } from "vitest";
import { callStatus, type CollectionCall, type CustomerCallState } from "@/lib/collection-calls";
import { customerRefOf } from "@/lib/collection-calls-server";

const base: CollectionCall = {
  id: "c", contact_name: "Test", contact_phone: null, outcome: "other", notes: null,
  promised_date: null, promised_amount: null, next_call_date: null, created_at: "2026-12-01T05:00:00Z", by: null,
};
const state = (call: Partial<CollectionCall>): CustomerCallState => ({ call: { ...base, ...call }, last: null });
const o = { today: "2026-12-10", hasPhone: true, overdue: true };

describe("callStatus", () => {
  it("puts a missing phone number first", () => {
    expect(callStatus(state({}), { ...o, hasPhone: false }).key).toBe("nophone");
  });
  it("is never called only when something is overdue", () => {
    expect(callStatus(undefined, o).key).toBe("never");
    expect(callStatus(undefined, { ...o, overdue: false }).key).toBe("none");
  });
  it("holds a promise through its own day and misses it the next", () => {
    expect(callStatus(state({ outcome: "promise", promised_date: "2026-12-10" }), o).key).toBe("promised");
    expect(callStatus(state({ outcome: "promise", promised_date: "2026-12-09" }), o).key).toBe("broken");
  });
  it("is due for a call on and after the next call date", () => {
    expect(callStatus(state({ outcome: "callback", next_call_date: "2026-12-09" }), o).key).toBe("today");
    expect(callStatus(state({ outcome: "callback", next_call_date: "2026-12-11" }), o).key).toBe("later");
  });
});

describe("customerRefOf", () => {
  it("gives an aggregator-billed case to the aggregator", () => {
    expect(customerRefOf({ id: "s", case: { id: "k", bill_to: "aggregator", aggregator_id: "a" } }))
      .toEqual({ column: "aggregator_id", id: "a" });
  });
  it("prefers the lead, then falls back to the guest booking", () => {
    expect(customerRefOf({ id: "s", booking: { id: "b", lead: { id: "l" } } })).toEqual({ column: "lead_id", id: "l" });
    expect(customerRefOf({ id: "s", booking: { id: "b", lead: null } })).toEqual({ column: "booking_id", id: "b" });
  });
});
