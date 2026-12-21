/**
 * The 14-day approval expiry: pure helpers shared by the server loaders, the
 * approvals page and the admin dry run. Client-safe (no server imports).
 *
 * Expiry itself is not switched on yet (app_settings.approval_expiry_enabled);
 * until it is, these only drive the countdown and the dry-run report.
 */
import type { WaitingItem } from "@/lib/waiting-for-me-types";

/** An approval with no decision lapses this many days after it was sent. */
export const APPROVAL_EXPIRY_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
export const APPROVAL_EXPIRY_MS = APPROVAL_EXPIRY_DAYS * DAY_MS;

/** The app_settings key that switches expiry on. Absent or anything but "true" means off. */
export const APPROVAL_EXPIRY_SETTING = "approval_expiry_enabled";

/** Shown while expiry is off, so nobody thinks the countdown will do anything yet. */
export const EXPIRY_OFF_HINT = `Approvals will lapse after ${APPROVAL_EXPIRY_DAYS} days once expiry is switched on`;

/** Amber at this many days left or fewer. */
export const EXPIRY_SOON_DAYS = 3;

export type Pin = NonNullable<WaitingItem["pinned"]>;

/** The item's own id (the uuid), from the list id "<kind>-<uuid>". */
export function itemIdOf(item: Pick<WaitingItem, "id" | "kind">): string {
  return item.id.startsWith(`${item.kind}-`) ? item.id.slice(item.kind.length + 1) : item.id;
}

export const pinKey = (kind: string, itemId: string) => `${kind}:${itemId}`;

/**
 * Fills clock_at, expires_at and pinned on an item. The clock is the kind's own
 * "sent for approval" time when there is one, else created_at. Kinds that never
 * lapse, and pinned items, get expires_at null.
 */
export function withExpiry(item: WaitingItem, pins: Map<string, Pin>): WaitingItem {
  const clock = item.clock_at && Number.isFinite(new Date(item.clock_at).getTime()) ? item.clock_at : item.created_at;
  const pinned = pins.get(pinKey(item.kind, itemIdOf(item))) ?? null;
  const start = new Date(clock).getTime();
  const expires = item.never_expires || pinned || !Number.isFinite(start) ? null : new Date(start + APPROVAL_EXPIRY_MS).toISOString();
  return { ...item, clock_at: clock, expires_at: expires, pinned };
}

export interface Expiry {
  /** Whole days left, rounded up; 0 once the 14 days are over. */
  daysLeft: number;
  tone: "quiet" | "soon" | "last";
  text: string;
}

/** The countdown for one item, or null when it never lapses or is pinned. */
export function expiryOf(item: Pick<WaitingItem, "expires_at">, now = Date.now()): Expiry | null {
  if (!item.expires_at) return null;
  const left = new Date(item.expires_at).getTime() - now;
  if (!Number.isFinite(left)) return null;
  if (left <= 0) return { daysLeft: 0, tone: "last", text: "Due to lapse today" };
  const daysLeft = Math.ceil(left / DAY_MS);
  return {
    daysLeft,
    tone: daysLeft <= 1 ? "last" : daysLeft <= EXPIRY_SOON_DAYS ? "soon" : "quiet",
    text: `${daysLeft} day${daysLeft === 1 ? "" : "s"} left`,
  };
}

/**
 * "Day 3 of 14": how long the item has been waiting, counted from its clock.
 * Shown in grey while expiry is off, so an old item reads as old, not as about to lapse.
 * Null when the item never lapses, is pinned, or has no usable clock.
 */
export function dayCountOf(item: Pick<WaitingItem, "expires_at" | "clock_at">, now = Date.now()): string | null {
  if (!item.expires_at || !item.clock_at) return null;
  const start = new Date(item.clock_at).getTime();
  if (!Number.isFinite(start)) return null;
  const day = Math.max(1, Math.floor((now - start) / DAY_MS) + 1);
  return `Day ${day} of ${APPROVAL_EXPIRY_DAYS}`;
}

/** True when the item's 14 days are over: it would lapse on the next run. */
export function wouldLapse(item: Pick<WaitingItem, "expires_at">, now = Date.now()): boolean {
  const e = expiryOf(item, now);
  return e !== null && e.daysLeft === 0;
}

/** True when the item lapses after now but within the next `days` days. */
export function lapsesWithin(item: Pick<WaitingItem, "expires_at">, days: number, now = Date.now()): boolean {
  if (!item.expires_at) return false;
  const left = new Date(item.expires_at).getTime() - now;
  return left > 0 && left <= days * DAY_MS;
}
