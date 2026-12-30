import { phoneSearchDigits } from "@/lib/phone-search";
import {
  HANDOFF_STATE_LABELS, isRealCompanyName, voBillParty,
  type BookingInboxRow, type HandoffState, type InboxRow,
} from "@/lib/tally-handoff";
import type { DepositInboxRow } from "@/types";

/** One search over everything the Tally Inbox lists, grouped by what it is. */
export const INBOX_SEARCH_GROUPS = [
  "verify", "billing_open", "booking_open", "deposit_open",
  "billing_done", "booking_done", "deposit_done",
] as const;
export type InboxSearchGroup = (typeof INBOX_SEARCH_GROUPS)[number];

export const INBOX_SEARCH_GROUP_LABELS: Record<InboxSearchGroup, string> = {
  verify: "Payments to verify",
  billing_open: "Invoices — pending",
  booking_open: "Booking invoices — pending",
  deposit_open: "Deposits — pending",
  billing_done: "Invoices — closed",
  booking_done: "Booking invoices — closed",
  deposit_done: "Deposits — accounted",
};

export type InboxFilter = "all" | "closed" | "to_verify";

/** Where picking a result takes the reader inside the inbox. */
export type InboxTarget =
  | { tab: "billing"; type: "contracts" | "bookings"; filter: InboxFilter; search: string; expandId?: string }
  | { tab: "deposits"; status: "open" | "closed"; search: string };

export interface InboxHit {
  id: string;
  title: string;
  detail: string;
  amount: number | null;
  target: InboxTarget;
}

export type InboxSearchResults = Partial<Record<InboxSearchGroup, InboxHit[]>>;

/** True when any field holds the term; a phone number also matches across spacing. */
export function inboxMatches(fields: (string | null | undefined)[], term: string): boolean {
  const lc = term.trim().toLowerCase();
  if (!lc) return true;
  const digits = phoneSearchDigits(term);
  return fields.some(
    (f) => !!f && (f.toLowerCase().includes(lc) || (!!digits && f.replace(/\D/g, "").includes(digits))),
  );
}

export function inboxPartyName(row: InboxRow): string {
  const lead = row.contract?.lead ?? row.proposal?.lead ?? row.invoice?.lead;
  if (lead) {
    if (isRealCompanyName(lead.company)) return lead.company;
    const name = [lead.first_name, lead.last_name].filter(Boolean).join(" ");
    return name || lead.email || "(unnamed)";
  }
  // VO statements carry no lead. The buyer is whoever the case's bill_to
  // names (the aggregator, for partner-billed cases) — not automatically the
  // end client, whose name never reaches the invoice in that case.
  const voParty = voBillParty(row);
  if (voParty) return voParty.name || "(unnamed)";
  return "(unknown party)";
}

const line = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");

export function statementHit(row: InboxRow, done: boolean): InboxHit {
  const lead = row.contract?.lead ?? row.proposal?.lead ?? row.invoice?.lead;
  const party = inboxPartyName(row);
  const person = [lead?.first_name, lead?.last_name].filter(Boolean).join(" ");
  const state = row.is_voided
    ? "Voided"
    : row.has_discrepancy
      ? "Discrepancy"
      : HANDOFF_STATE_LABELS[row.handoff_state as HandoffState] ?? null;
  return {
    id: row.statement_id,
    title: party,
    detail: line(
      row.statement_number,
      row.contract?.contract_number ?? row.proposal?.proposal_number,
      person && person !== party ? person : null,
      state,
    ),
    amount: row.statement_total_amount,
    target: {
      tab: "billing", type: "contracts", filter: done ? "closed" : "all",
      search: row.statement_number ?? party, expandId: row.statement_id,
    },
  };
}

export function bookingHit(row: BookingInboxRow, done: boolean): InboxHit {
  return {
    id: row.task_id,
    title: row.customer_name || "(unnamed)",
    detail: line(row.booking_number, row.space_name, row.location_name, row.has_discrepancy ? "Discrepancy" : null),
    amount: row.statement_total_amount,
    target: {
      tab: "billing", type: "bookings", filter: done ? "closed" : "all",
      search: row.booking_number ?? row.customer_name ?? "", expandId: row.task_id,
    },
  };
}

export function depositHit(row: DepositInboxRow, done: boolean): InboxHit {
  return {
    id: `${row.kind}-${row.id}`,
    title: row.party_name,
    detail: line(
      row.kind === "topup" ? "Top-up" : row.kind === "part" ? `Deposit part ${row.part_seq}` : "Security deposit",
      row.contract_number,
      row.proposal_number,
      row.contact_name !== row.party_name ? row.contact_name : null,
    ),
    amount: row.amount,
    target: {
      tab: "deposits", status: done ? "closed" : "open",
      search: row.proposal_number || row.contract_number || row.party_name,
    },
  };
}
