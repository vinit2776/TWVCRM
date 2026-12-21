import { describe, it, expect } from "vitest";
import { APPROVAL_EXPIRY_MS, dayCountOf, expiryOf, itemIdOf, lapsesWithin, pinKey, withExpiry, wouldLapse, type Pin } from "@/lib/approval-expiry";
import type { WaitingItem } from "@/lib/waiting-for-me-types";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-21T06:00:00Z");
const ID = "0b6f6a39-3c1e-4c55-9d5e-1f2a3b4c5d6e";

const item = (over: Partial<WaitingItem> = {}): WaitingItem => ({
  id: `vendor_bill-${ID}`,
  kind: "vendor_bill",
  label: "Vendor bill",
  title: "Bill",
  subtitle: "",
  link: "/",
  created_at: new Date(NOW - 20 * DAY).toISOString(),
  inline: false,
  ...over,
});

describe("itemIdOf", () => {
  it("strips the kind prefix, keeping the uuid's own hyphens", () => {
    expect(itemIdOf(item())).toBe(ID);
    expect(itemIdOf(item({ kind: "rent_payment", id: `rent_payment-${ID}` }))).toBe(ID);
  });
});

describe("withExpiry", () => {
  it("uses the kind's clock over created_at", () => {
    const clock = new Date(NOW - 2 * DAY).toISOString();
    const out = withExpiry(item({ clock_at: clock }), new Map());
    expect(out.clock_at).toBe(clock);
    expect(out.expires_at).toBe(new Date(NOW - 2 * DAY + APPROVAL_EXPIRY_MS).toISOString());
    expect(out.pinned).toBeNull();
  });
  it("falls back to created_at when the clock is missing or unreadable", () => {
    const a = withExpiry(item(), new Map());
    const b = withExpiry(item({ clock_at: "not a date" }), new Map());
    expect(a.clock_at).toBe(a.created_at);
    expect(b.clock_at).toBe(b.created_at);
  });
  it("never expires a pinned item or a kind with its own deadline", () => {
    const pin: Pin = { by_name: "Asha", at: new Date(NOW).toISOString(), note: null };
    const pinned = withExpiry(item(), new Map([[pinKey("vendor_bill", ID), pin]]));
    expect(pinned.expires_at).toBeNull();
    expect(pinned.pinned).toEqual(pin);
    expect(withExpiry(item({ never_expires: true }), new Map()).expires_at).toBeNull();
  });
  it("does not take a pin from another kind with the same id", () => {
    const pin: Pin = { by_name: "Asha", at: new Date(NOW).toISOString() };
    const out = withExpiry(item(), new Map([[pinKey("refund", ID), pin]]));
    expect(out.pinned).toBeNull();
    expect(out.expires_at).not.toBeNull();
  });
});

describe("expiryOf", () => {
  const at = (daysFromNow: number) => ({ expires_at: new Date(NOW + daysFromNow * DAY).toISOString() });
  it("is null when the item never lapses", () => {
    expect(expiryOf({ expires_at: null }, NOW)).toBeNull();
    expect(expiryOf({}, NOW)).toBeNull();
  });
  it("counts whole days left, rounded up, quiet above three", () => {
    expect(expiryOf(at(12), NOW)).toEqual({ daysLeft: 12, tone: "quiet", text: "12 days left" });
    expect(expiryOf(at(3.5), NOW)?.daysLeft).toBe(4);
  });
  it("turns amber at three days or fewer and red at one", () => {
    expect(expiryOf(at(3), NOW)?.tone).toBe("soon");
    expect(expiryOf(at(2), NOW)?.tone).toBe("soon");
    expect(expiryOf(at(1), NOW)).toEqual({ daysLeft: 1, tone: "last", text: "1 day left" });
    expect(expiryOf(at(0.2), NOW)?.text).toBe("1 day left");
  });
  it("says due to lapse today once the 14 days are over", () => {
    expect(expiryOf(at(0), NOW)).toEqual({ daysLeft: 0, tone: "last", text: "Due to lapse today" });
    expect(expiryOf(at(-5), NOW)?.text).toBe("Due to lapse today");
  });
});

describe("wouldLapse / lapsesWithin", () => {
  it("lapses only once the clock is older than 14 days", () => {
    const old = withExpiry(item({ clock_at: new Date(NOW - 15 * DAY).toISOString() }), new Map());
    const fresh = withExpiry(item({ clock_at: new Date(NOW - 13 * DAY).toISOString() }), new Map());
    expect(wouldLapse(old, NOW)).toBe(true);
    expect(wouldLapse(fresh, NOW)).toBe(false);
    expect(lapsesWithin(fresh, 3, NOW)).toBe(true);
    expect(lapsesWithin(old, 3, NOW)).toBe(false);
  });
  it("leaves pinned and never-expiring items out", () => {
    expect(wouldLapse({ expires_at: null }, NOW)).toBe(false);
    expect(lapsesWithin({ expires_at: null }, 3, NOW)).toBe(false);
  });
  it("does not count items further out than the window", () => {
    expect(lapsesWithin({ expires_at: new Date(NOW + 4 * DAY).toISOString() }, 3, NOW)).toBe(false);
  });
});

describe("dayCountOf", () => {
  const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
  const clocked = (daysAgo: number) => ({ clock_at: at(daysAgo), expires_at: new Date(NOW - daysAgo * DAY + APPROVAL_EXPIRY_MS).toISOString() });

  it("counts the first day as day 1", () => {
    expect(dayCountOf(clocked(0), NOW)).toBe("Day 1 of 14");
  });
  it("keeps counting past 14 while expiry is off", () => {
    expect(dayCountOf(clocked(45.5), NOW)).toBe("Day 46 of 14");
  });
  it("shows nothing for items that never lapse or are pinned", () => {
    expect(dayCountOf({ clock_at: at(3), expires_at: null }, NOW)).toBeNull();
  });
});
