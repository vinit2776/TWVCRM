/**
 * The pure half of the 14-day approval expiry run: which items a run picks up,
 * which kinds it leaves for a person, and the result shape the cron, the admin
 * "Run now" button and the page all share. Client-safe (no server imports).
 */
import { APPROVAL_EXPIRY_DAYS, itemIdOf, wouldLapse } from "@/lib/approval-expiry";
import type { WaitingItem } from "@/lib/waiting-for-me-types";

/** Written as the reject reason on every lapsed item. Owner-approved wording; do not change. */
export const EXPIRY_REASON = `Expired: not acted on in ${APPROVAL_EXPIRY_DAYS} days, please raise again`;

/** Shown as who acted, in notices ("Auto-expiry rejected it"). */
export const EXPIRY_ACTOR_NAME = "Auto-expiry";

/** Recorded in the audit trail as the (non-user) actor; logAudit keeps it as _actor_label. */
export const EXPIRY_AUDIT_ACTOR = "auto-expiry";

/** Most items one run touches. Anything past this waits for the next run. */
export const MAX_EXPIRIES_PER_RUN = 200;

/**
 * Kinds the run never closes on its own, and why. Everything else on the
 * dry-run list is expired by its kind's helper.
 */
export const SKIPPED_KINDS: Record<string, string> = {
  special_clause: "Needs a person: asking for changes rebuilds the agreement PDF, which is not run unattended",
  deposit_waiver: "Needs a person: a zero-deposit waiver has no reject, only the code or a resend",
  deposit_refund: "Needs a person: the reject_deposit_refund function only accepts an admin as the one who rejects",
  booking_waiver: "Never lapses: the 15-minute code has its own deadline",
};

/** Every kind the run knows how to expire. A kind not listed here (and not skipped) is reported, not guessed at. */
export const EXPIRABLE_KINDS = [
  "approval_request",
  "vendor_bill",
  "material_request",
  "task_spend",
  "po_advance",
  "stock_transfer",
  "electricity_bill",
  "leave",
  "petty_request",
  "petty_entry",
  "refund",
  "exit_settlement",
  "exit_claims",
  "deposit_adjustment",
  "moratorium",
  "addendum",
  "case_addendum",
  "rent_payment",
] as const;
export type ExpirableKind = (typeof EXPIRABLE_KINDS)[number];

const EXPIRABLE = new Set<string>(EXPIRABLE_KINDS);

export interface ExpiryTarget {
  kind: string;
  /** The item's own row id (uuid). */
  id: string;
  label: string;
  title: string;
  amount: number | null;
  clock_at: string | null;
}

export interface ExpiryEntry {
  kind: string;
  id: string;
  label: string;
  title: string;
  amount?: number | null;
}

export interface ExpiryRunResult {
  dry_run: boolean;
  /** Items that had lapsed when the run started. */
  due: number;
  expired: (ExpiryEntry & { note?: string })[];
  /** Decided by someone between the list being read and the update: left alone. */
  already_decided: ExpiryEntry[];
  skipped: (ExpiryEntry & { why: string })[];
  failed: (ExpiryEntry & { error: string })[];
  /** Lapsed items left for the next run (over the per-run cap, or out of time). */
  left_for_next_run: number;
}

export function toTarget(item: WaitingItem): ExpiryTarget {
  return {
    kind: item.kind,
    id: itemIdOf(item),
    label: item.label,
    title: item.title,
    amount: item.amount ?? null,
    clock_at: item.clock_at ?? item.created_at ?? null,
  };
}

/** Why the run leaves an item alone before even reading it, or null when it should be tried. */
export function skipReasonFor(item: Pick<WaitingItem, "kind" | "never_expires" | "pinned" | "expires_at">): string | null {
  if (item.pinned) return "Pinned: kept from lapsing";
  if (item.never_expires) return "Never lapses: it has its own short deadline";
  if (!item.expires_at) return "Not on the 14-day clock";
  const skip = SKIPPED_KINDS[item.kind];
  if (skip) return skip;
  if (!EXPIRABLE.has(item.kind)) return `Needs a person: the run does not know how to close a "${item.kind}"`;
  return null;
}

export interface ExpiryPlan {
  /** To try, oldest clock first, at most `max`. */
  run: ExpiryTarget[];
  /** Known up front to be left for a person. */
  skipped: (ExpiryEntry & { why: string })[];
  /** Lapsed and runnable, but over the cap. */
  over_cap: number;
  due: number;
}

/**
 * Picks what a run will touch from the dry-run list: only items whose 14 days
 * are over (checked again here, so a stale list cannot widen it), one per id,
 * oldest first, capped.
 */
export function planExpiryRun(items: WaitingItem[], now = Date.now(), max = MAX_EXPIRIES_PER_RUN): ExpiryPlan {
  const seen = new Set<string>();
  const lapsed: WaitingItem[] = [];
  for (const i of items) {
    if (seen.has(i.id)) continue;
    seen.add(i.id);
    // Pinned and never-lapsing items carry no expires_at, so wouldLapse leaves them out.
    if (wouldLapse(i, now)) lapsed.push(i);
  }
  const skipped: ExpiryPlan["skipped"] = [];
  const runnable: ExpiryTarget[] = [];
  for (const i of lapsed) {
    const why = skipReasonFor(i);
    if (why) skipped.push({ ...entryOf(toTarget(i)), why });
    else runnable.push(toTarget(i));
  }
  runnable.sort((a, b) => timeOf(a.clock_at) - timeOf(b.clock_at));
  return {
    run: runnable.slice(0, Math.max(0, max)),
    skipped,
    over_cap: Math.max(0, runnable.length - Math.max(0, max)),
    due: runnable.length + skipped.length,
  };
}

const timeOf = (iso: string | null) => {
  const t = iso ? new Date(iso).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
};

export function entryOf(t: ExpiryTarget): ExpiryEntry {
  return { kind: t.kind, id: t.id, label: t.label, title: t.title, amount: t.amount };
}

/** What one kind helper reports for one item. */
export type ExpireOutcome =
  | { status: "expired"; note?: string }
  | { status: "already_decided" }
  | { status: "skipped"; why: string };

/** Folds one item's outcome (or thrown error) into the run result. */
export function recordOutcome(result: ExpiryRunResult, target: ExpiryTarget, outcome: ExpireOutcome | { status: "failed"; error: string }): void {
  const e = entryOf(target);
  switch (outcome.status) {
    case "expired":
      result.expired.push(outcome.note ? { ...e, note: outcome.note } : e);
      break;
    case "already_decided":
      result.already_decided.push(e);
      break;
    case "skipped":
      result.skipped.push({ ...e, why: outcome.why });
      break;
    case "failed":
      result.failed.push({ ...e, error: outcome.error });
      break;
  }
}

export function emptyResult(dryRun: boolean): ExpiryRunResult {
  return { dry_run: dryRun, due: 0, expired: [], already_decided: [], skipped: [], failed: [], left_for_next_run: 0 };
}

/** One line for a toast or log: "12 expired, 2 skipped, 1 failed". */
export function summarizeRun(r: ExpiryRunResult): string {
  const parts = [`${r.expired.length} ${r.dry_run ? "would expire" : "expired"}`];
  if (r.already_decided.length) parts.push(`${r.already_decided.length} already decided`);
  if (r.skipped.length) parts.push(`${r.skipped.length} skipped`);
  if (r.failed.length) parts.push(`${r.failed.length} failed`);
  if (r.left_for_next_run) parts.push(`${r.left_for_next_run} left for the next run`);
  return parts.join(", ");
}
