/**
 * The call log behind the receivables page: what was said, when to call again,
 * and which customers need a call today.
 */

export const CALL_OUTCOMES = {
  promise: "Promised to pay",
  callback: "Call back later",
  noanswer: "No answer",
  dispute: "Disputes the bill",
  service: "Service problem",
  gst: "Needs a GST invoice",
  paid: "Says already paid",
  wrong: "Wrong number",
  other: "Other",
} as const;
export type CallOutcome = keyof typeof CALL_OUTCOMES;

/**
 * Outcomes that only record the call: the work they ask for is done elsewhere.
 * The first two apply only while raising issues from a call is not switched on.
 */
export const CALL_OUTCOME_HINTS: Partial<Record<CallOutcome, string>> = {
  dispute: "This records the call. Raise the query on the invoice as usual.",
  service: "This records the call. Raise the ticket or task as usual.",
  gst: "This records the call. Use Convert to GST on the invoice.",
  paid: "This records the call. Use Report paid or Record payment on the invoice.",
  wrong: "Correct the number on the Contacts tab.",
};

export interface CollectionCall {
  id: string;
  contact_name: string;
  contact_phone: string | null;
  outcome: CallOutcome;
  notes: string | null;
  promised_date: string | null;
  promised_amount: number | null;
  next_call_date: string | null;
  created_at: string;
  by: string | null;
}

/** The last time a person tried the customer. Automatic reminders are not this. */
export interface LastContact {
  at: string;
  by: string | null;
  label: string;
}

export interface CustomerCallState {
  call: CollectionCall | null;
  last: LastContact | null;
}

export type CallStatusKey = "today" | "broken" | "promised" | "later" | "never" | "nophone" | "none";

export interface CallStatus {
  key: CallStatusKey;
  date?: string;
}

/** `today` and the stored dates are YYYY-MM-DD in IST, so they compare as text. */
export function callStatus(
  state: CustomerCallState | undefined,
  o: { today: string; hasPhone: boolean; overdue: boolean },
): CallStatus {
  if (!o.hasPhone) return { key: "nophone" };
  const call = state?.call;
  if (!call) return { key: o.overdue ? "never" : "none" };
  if (call.outcome === "promise" && call.promised_date) {
    return { key: call.promised_date < o.today ? "broken" : "promised", date: call.promised_date };
  }
  if (call.next_call_date) {
    return { key: call.next_call_date <= o.today ? "today" : "later", date: call.next_call_date };
  }
  return { key: "none" };
}

export const CALL_CHIPS = [
  { key: "all", label: "All" },
  { key: "today", label: "To call today" },
  { key: "broken", label: "Promise missed" },
  { key: "never", label: "Never called" },
  { key: "promised", label: "Promised" },
  { key: "nophone", label: "No phone" },
] as const;
export type CallChip = (typeof CALL_CHIPS)[number]["key"];
