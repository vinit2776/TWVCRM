/**
 * Issues a customer has open: tasks raised for service problems and queries on
 * their invoices, shown to accounts before they call.
 */

import type { FacilityScope } from "@/types";

/** What a service problem is about. `sales` goes to the customer's sales owner. */
export const ISSUE_KINDS = {
  it: { label: "Internet / IT", scope: "it" },
  ac: { label: "AC", scope: "hvac" },
  electrical: { label: "Electrical", scope: "electrical" },
  plumbing: { label: "Plumbing", scope: "plumbing" },
  cleaning: { label: "Cleaning", scope: "housekeeping" },
  security: { label: "Security", scope: "security" },
  building: { label: "Building / other", scope: "facility" },
  sales: { label: "Staff, service or deal terms", scope: "other" },
} as const satisfies Record<string, { label: string; scope: FacilityScope }>;
export type IssueKind = keyof typeof ISSUE_KINDS;

export interface CustomerIssue {
  type: "task" | "query";
  id: string;
  title: string;
  /** Task number, or the invoice a query is on. */
  reference: string;
  status: string;
  open: boolean;
  /** The payment call that raised it, if one did. */
  callId: string | null;
  createdAt: string;
  assignee: string | null;
  href: string;
}

export interface IssueContext {
  /** False until the database can link a call to what it raised. */
  available: boolean;
  owner: { id: string; name: string } | null;
  /** Null when the customer has no contract to take the centre from. */
  locationId: string | null;
  locations: Array<{ id: string; name: string }>;
  /** Offered when the customer has no sales owner. */
  people: Array<{ id: string; name: string }>;
  issues: CustomerIssue[];
}

/** Open first, newest first within each. */
export function sortIssues(issues: CustomerIssue[]): CustomerIssue[] {
  return [...issues].sort((a, b) => Number(b.open) - Number(a.open) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

const TITLE_MAX = 100;

export function taskTitle(customer: string, notes: string): string {
  const line = notes.trim().split("\n")[0].trim();
  const title = `${customer}: ${line}`;
  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1).trimEnd()}…` : title;
}

/** Amounts are left out: facility staff read these tasks. */
export function taskDescription(o: {
  notes: string;
  contactName: string;
  contactPhone?: string | null;
  loggedBy: string;
  invoices: string[];
}): string {
  return [
    o.notes.trim(),
    "",
    `Raised on a payment call with ${o.contactName}${o.contactPhone ? ` (${o.contactPhone})` : ""}, logged by ${o.loggedBy}.`,
    o.invoices.length ? `Invoices discussed: ${o.invoices.join(", ")}` : "",
  ].join("\n").trim();
}

/** Who a disputed bill is put to: the sales owner and accounts. */
export function disputeAudience(ownerId: string | null, accountsIds: string[]) {
  const ids = [...new Set([...(ownerId ? [ownerId] : []), ...accountsIds])];
  return ids.length
    ? { audience: "users" as const, audience_user_ids: ids }
    : { audience: "all" as const };
}
