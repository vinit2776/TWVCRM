/**
 * Rules for "Clean up…" on the approvals page: rejecting many old requests at
 * once with one shared reason. Pure, so it is tested on its own.
 */
import type { WaitingItem } from "@/lib/waiting-for-me-types";

/**
 * One reason goes on every item, so it must satisfy the strictest route
 * (deposit refunds and clause changes ask for 10 characters).
 */
export const CLEAN_UP_MIN_REASON = 10;

/**
 * Only a plain "Reject" closes a request for good. "Send back", "Return for
 * changes" and "Ask for changes" hand it back to the requester, which is not
 * a clean-up, so those (and kinds with no reject at all) are opened one by one.
 */
export function isBulkRejectable(item: WaitingItem): boolean {
  const r = item.decision?.reject;
  return Boolean(r && r.label === "Reject" && r.minLength <= CLEAN_UP_MIN_REASON);
}

export function splitForCleanUp(items: WaitingItem[]): { closable: WaitingItem[]; manual: WaitingItem[] } {
  const closable: WaitingItem[] = [];
  const manual: WaitingItem[] = [];
  items.forEach((i) => (isBulkRejectable(i) ? closable : manual).push(i));
  return { closable, manual };
}

/** The body fields a reject request needs: the shared reason in each of its reason keys. */
export function cleanUpBody(reasonKeys: string[], reason: string): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  reasonKeys.forEach((k) => { body[k] = reason; });
  return body;
}

/** "19 material requests, 14 vendor bills, 7 PO advances": most common first. */
export function kindSummary(items: WaitingItem[]): string {
  const counts = new Map<string, number>();
  items.forEach((i) => counts.set(i.label, (counts.get(i.label) ?? 0) + 1));
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([label, n]) => `${n} × ${label}`)
    .join(", ");
}
