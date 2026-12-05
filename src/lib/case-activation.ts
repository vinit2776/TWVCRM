/**
 * What still stands between a Virtual Office case and going live, and what is
 * happening about any money still owed on it. Read-only: it reports the gates
 * the system already applies and never changes a case.
 */
import { CASE_PRE_ACTIVATION_STATUSES } from "@/lib/constants";
import { STAGES, hasReachedCustomer, type DeliveryMarkers } from "@/lib/payment-reminder";
import { casePaysUpfront } from "@/lib/vo-execution-gate";

export type RequirementState = "done" | "pending" | "waiting";
export type RequirementTab = "documents" | "compliance" | "billing" | "agreement";

export interface ActivationRequirement {
  key: "documents" | "compliance" | "invoice" | "delivery" | "payment" | "agreement" | "signature" | "activation";
  title: string;
  state: RequirementState;
  detail: string;
  who: string;
  tab: RequirementTab | null;
}

export type ReminderState = "scheduled" | "due" | "on_hold" | "not_covered";

export interface InvoiceReminder {
  statementId: string;
  statementNumber: string;
  total: number;
  partiallyPaid: boolean;
  dueDate: string | null;
  daysOverdue: number | null;
  sentCount: number;
  lastSentAt: string | null;
  state: ReminderState;
  message: string;
}

export interface ActivationStatement extends DeliveryMarkers {
  id: string;
  statement_number: string;
  status: string;
  payment_status: string;
  total_amount: number;
  due_date: string | null;
  contract_id: string | null;
  proposal_id: string | null;
  invoice_id: string | null;
  reminder_count: number | null;
  last_reminder_sent_at: string | null;
  cancellation_requested_at: string | null;
}

export interface ActivationInput {
  status: string;
  aggregatorId: string | null;
  billingMethod: string | null;
  documents: { label: string; is_required: boolean; status: string }[];
  checks: { check_name: string; status: string }[];
  agreementStatus: string | null;
  /** Non-voided statements on the case, newest first. */
  statements: ActivationStatement[];
  termPaid: boolean;
  /** Today in IST, YYYY-MM-DD. */
  today: string;
}

export interface ActivationView {
  /** Null once the case is live or closed. */
  requirements: ActivationRequirement[] | null;
  pendingCount: number;
  paysUpfront: boolean;
  billingNote: string | null;
  reminders: InvoiceReminder[];
}

const DAY_MS = 86_400_000;

function addDays(ymd: string, days: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

function readable(ymd: string): string {
  return new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", {
    day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
  });
}

function listNames(names: string[]): string {
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
}

/**
 * Mirrors the daily reminder job and the Send reminder button: both find the
 * customer through a contract, proposal or proforma, so an invoice linked only
 * to the case reaches neither.
 */
export function invoiceReminder(s: ActivationStatement, today: string): InvoiceReminder {
  const daysOverdue = s.due_date ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${s.due_date}T00:00:00Z`)) / DAY_MS) : null;
  const sentCount = s.reminder_count ?? 0;
  const base = {
    statementId: s.id,
    statementNumber: s.statement_number,
    total: Number(s.total_amount),
    partiallyPaid: s.payment_status === "partially_paid",
    dueDate: s.due_date,
    daysOverdue,
    sentCount,
    lastSentAt: s.last_reminder_sent_at,
  };

  if (!s.contract_id && !s.proposal_id && !s.invoice_id) {
    return {
      ...base,
      state: "not_covered",
      message: "Reminders do not work for this invoice yet, neither the daily ones nor Send reminder. Follow up with the customer directly.",
    };
  }
  if (!s.due_date) return { ...base, state: "on_hold", message: "No due date, so no reminders are scheduled." };
  if (!hasReachedCustomer(s)) {
    return { ...base, state: "on_hold", message: "On hold until the invoice has been sent to the customer." };
  }

  const next = STAGES[sentCount];
  if (!next) {
    const every = STAGES[STAGES.length - 1].perpetualEveryDays;
    return { ...base, state: "scheduled", message: every ? `Repeats every ${every} days until paid.` : "All reminders have been sent." };
  }
  const on = addDays(s.due_date, next.day);
  return on <= today
    ? { ...base, state: "due", message: "A reminder is due at the next daily run." }
    : { ...base, state: "scheduled", message: `Next automatic reminder on ${readable(on)}.` };
}

/**
 * Where to go to move an item on: its own place when it can be done now, the
 * first thing holding it up when it is waiting, and the status change when only
 * marking the case active is left.
 */
export function shortcutFor(all: ActivationRequirement[], item: ActivationRequirement): RequirementTab | "status" | null {
  if (item.state === "done") return null;
  if (item.state === "pending") return item.tab ?? (item.key === "activation" ? "status" : null);
  // A signature held for money is unblocked in billing, not wherever is first in the list.
  if (item.key === "signature" && all.some((r) => r.key === "agreement" && r.state === "done") && all.some((r) => r.key === "payment" && r.state !== "done")) {
    return "billing";
  }
  return all.slice(0, all.indexOf(item)).find((r) => r.state === "pending" && r.tab)?.tab ?? null;
}

export function buildActivationView(input: ActivationInput): ActivationView {
  const paysUpfront = casePaysUpfront(input.aggregatorId, input.billingMethod);
  const reminders = input.status === "lapsed" ? [] : input.statements
    .filter((s) =>
      (s.status === "finalized" || s.status === "exported") &&
      (s.payment_status === "unpaid" || s.payment_status === "partially_paid") &&
      !s.cancellation_requested_at)
    .map((s) => invoiceReminder(s, input.today));
  const billingNote = paysUpfront
    ? null
    : "Billed to the aggregator after the fact, so payment does not hold activation. Automatic reminders do not cover the aggregator's invoice yet.";

  if (!(CASE_PRE_ACTIVATION_STATUSES as readonly string[]).includes(input.status)) {
    return { requirements: null, pendingCount: 0, paysUpfront, billingNote, reminders };
  }

  const requirements: ActivationRequirement[] = [];

  const required = input.documents.filter((d) => d.is_required);
  const missing = required.filter((d) => d.status !== "approved" && d.status !== "waived");
  requirements.push({
    key: "documents",
    title: "Required documents approved",
    state: missing.length ? "pending" : "done",
    detail: !required.length ? "No required documents are listed." : missing.length
      ? `${required.length - missing.length} of ${required.length} done. Waiting for ${listNames(missing.map((d) => d.label))}.`
      : `All ${required.length} done.`,
    who: "Sales or office admin",
    tab: "documents",
  });

  const open = input.checks.filter((c) => c.status !== "passed" && c.status !== "waived");
  requirements.push({
    key: "compliance",
    title: "Compliance checks passed",
    state: open.length ? "pending" : "done",
    detail: !input.checks.length ? "No checks are listed." : open.length
      ? `${open.length} open: ${listNames(open.map((c) => c.check_name))}.`
      : `All ${input.checks.length} passed or waived.`,
    who: "Sales, coordinator, manager or office admin",
    tab: "compliance",
  });

  if (paysUpfront) {
    const bill = input.statements[0] ?? null;
    const raised = input.termPaid || !!bill;
    const sent = input.termPaid || (!!bill && hasReachedCustomer(bill));
    requirements.push({
      key: "invoice",
      title: "Invoice raised",
      state: raised ? "done" : "pending",
      detail: bill ? bill.statement_number : raised ? "Covered by the renewal bill." : "No invoice on this case yet.",
      who: "Sales or accounts",
      tab: "billing",
    });
    requirements.push({
      key: "delivery",
      title: "Invoice sent to the customer",
      state: sent ? "done" : raised ? "pending" : "waiting",
      detail: sent ? "Sent." : raised ? "No record that it has been sent." : "Waits for the invoice.",
      who: "Accounts",
      tab: "billing",
    });
    requirements.push({
      key: "payment",
      title: "Payment received",
      state: input.termPaid ? "done" : raised ? "pending" : "waiting",
      detail: input.termPaid ? "Received." : bill?.payment_status === "partially_paid" ? "Partly paid. The balance is still due." : raised ? "Not received." : "Waits for the invoice.",
      who: "Customer, recorded by accounts",
      tab: "billing",
    });
  }

  const signed = input.agreementStatus === "executed";
  requirements.push({
    key: "agreement",
    title: "Agreement prepared",
    state: input.agreementStatus ? "done" : "pending",
    detail: input.agreementStatus ? "Prepared." : "No leave and license agreement yet.",
    who: "Sales or office admin",
    tab: "agreement",
  });
  const heldForPayment = paysUpfront && !input.termPaid;
  requirements.push({
    key: "signature",
    title: "Agreement signed",
    state: signed ? "done" : !input.agreementStatus || heldForPayment ? "waiting" : "pending",
    detail: signed ? "Signed." : !input.agreementStatus ? "Waits for the agreement." : heldForPayment ? "Cannot be signed until payment is received." : "Awaiting signature.",
    who: "Client",
    tab: "agreement",
  });

  const pendingCount = requirements.filter((r) => r.state !== "done").length;
  requirements.push({
    key: "activation",
    title: "Case marked active",
    state: pendingCount ? "waiting" : "pending",
    detail: pendingCount ? "Follows once everything above is done." : "Everything is done. Use Change Status to mark it active.",
    who: "System or staff",
    tab: null,
  });

  return { requirements, pendingCount, paysUpfront, billingNote, reminders };
}
