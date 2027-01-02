import { itemIdOf } from "@/lib/approval-expiry";
import type { WaitingItem } from "@/lib/waiting-for-me-types";

/** The query parameter that opens one request on the Approvals page. */
export const APPROVAL_LINK_PARAM = "item";

/** Keyed on the row's own id, which is the same on both tabs whatever the kind is called. */
export function approvalLink(origin: string, item: Pick<WaitingItem, "id" | "kind">): string {
  return `${origin}/approvals?${APPROVAL_LINK_PARAM}=${encodeURIComponent(itemIdOf(item))}`;
}

export function findLinked<T extends Pick<WaitingItem, "id" | "kind">>(items: T[], linked: string | null): T | null {
  return linked ? (items.find((i) => itemIdOf(i) === linked) ?? null) : null;
}
