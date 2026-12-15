/**
 * What is left on a billing statement: the step tracker, who acts now, how to
 * move it on, what finishes it, and whether it is late.
 *
 * The step logic is the one the Tally Inbox row tracker uses, moved here so the
 * inbox and the statement's "what's left" bar can never disagree.
 *
 * Late rules (owner decision 4, per flow):
 *   - Waiting on the customer to pay: late once the due date has passed.
 *     No due date, never late.
 *   - Waiting on our side (send, issue GST, send invoice, mark accounted):
 *     late after 48 hours, the same line as the inbox's "Aging > 48h".
 *   - Drafts: late after 3 days, so month-end drafts aren't red on day one.
 */
import type { HandoffState } from "@/lib/tally-handoff";

export type StepStatus = "done" | "current" | "pending";
export interface TrackerStep { label: string; status: StepStatus }

/** The parts of an inbox row the steps and the bar need. */
export interface StatementFacts {
  statementId: string;
  /** billing_statements.status: draft / finalized / sent / exported / voided. */
  status?: string | null;
  handoffState: HandoffState | null;
  paymentStatus: string | null;
  billingMode?: string | null;
  piWasCancelled?: boolean;
  totalAmount: number;
  totalPaid?: number;
  dueDate?: string | null;
  proformaSentAt?: string | null;
  /** When the current step started (inbox state_changed_at, or the statement's own dates). */
  since?: string | null;
  partyName?: string | null;
  isVoided?: boolean;
  isHeld?: boolean;
  holdReason?: string | null;
  hasDiscrepancy?: boolean;
  cancellationRequested?: boolean;
  gstWaived?: boolean;
  writtenOff?: boolean;
}

export type Actor = "customer" | "accounts" | "billing" | "approver" | "nobody";

export interface NextStepAction { label: string; href?: string; inThisWindow?: boolean }

export interface NextStep {
  flowLabel: string;
  steps: TrackerStep[];
  finished: boolean;
  actor: Actor;
  /** "Now waiting on" line. */
  waitingOn: string;
  /** How to move it on, in words. */
  youCan: string;
  action?: NextStepAction;
  /** What finishes the whole statement. */
  finishes: string;
  stepsLeft: number;
  since: string | null;
  late: boolean;
  /** "Waiting 3 days on Accounts" / "4 days past the due date". */
  ageText: string | null;
}

const DAY_MS = 86_400_000;
const OUR_SIDE_LATE_MS = 48 * 3_600_000;
const DRAFT_LATE_MS = 3 * DAY_MS;

export const ACTOR_LABELS: Record<Actor, string> = {
  customer: "The customer",
  accounts: "Accounts",
  billing: "Accounts or Sales",
  approver: "An admin or manager",
  nobody: "Nobody",
};

function buildSteps(labels: string[], doneFlags: boolean[]): TrackerStep[] {
  return labels.map((label, i) => {
    if (doneFlags[i]) return { label, status: "done" };
    if (i === 0 || doneFlags[i - 1]) return { label, status: "current" };
    return { label, status: "pending" };
  });
}

/** The inbox's step tracker, for one statement. Labels may contain "\n". */
export function statementSteps(f: Pick<StatementFacts, "handoffState" | "paymentStatus" | "billingMode" | "piWasCancelled" | "proformaSentAt" | "status">): { flowLabel: string; steps: TrackerStep[] } {
  const state = f.handoffState;
  const paid = f.paymentStatus === "paid";
  const isComplete = state === "complete";
  const inStates = (...ss: string[]) => !!state && ss.includes(state);

  if (f.billingMode === "gst_direct") {
    const gstReady = inStates("ready_to_send", "gst_sent", "gst_sent_awaiting_payment", "paid_awaiting_receipt_record", "complete");
    const linkSent = inStates("gst_sent", "gst_sent_awaiting_payment", "paid_awaiting_receipt_record", "complete") || paid;
    const pmtDone = paid || inStates("paid_awaiting_receipt_record", "complete");
    const requested = !!state || (f.status != null && f.status !== "draft");
    return {
      flowLabel: "GST Direct",
      steps: buildSteps(
        ["GST\nRequested", "GST in\nTally", "Invoice +\nLink Sent", "Collect\nPayment", "Done"],
        [requested, gstReady, linkSent, pmtDone, isComplete],
      ),
    };
  }
  if (f.piWasCancelled) {
    const gstReady = inStates("ready_to_send", "gst_sent_awaiting_payment", "paid_awaiting_receipt_record", "complete");
    const emailSent = inStates("gst_sent_awaiting_payment", "paid_awaiting_receipt_record", "complete");
    const pmtDone = paid || inStates("paid_awaiting_receipt_record", "complete");
    return {
      flowLabel: "Override",
      steps: buildSteps(
        ["PI\nCancelled", "GST in\nTally", "Link +\nEmail Sent", "Collect\nPayment", "Done"],
        [true, gstReady, emailSent, pmtDone, isComplete],
      ),
    };
  }
  const pmtDone = paid || inStates("pi_paid_awaiting_gst", "name_check_pending", "ready_to_send", "gst_sent", "paid_awaiting_receipt_record", "complete");
  const gstReady = inStates("ready_to_send", "gst_sent", "paid_awaiting_receipt_record", "complete");
  const invoiceSent = inStates("gst_sent", "paid_awaiting_receipt_record", "complete");
  // Inbox rows always have a PI out already; a draft or unsent statement doesn't.
  const piSent = !!state || !!f.proformaSentAt || pmtDone || f.status === "sent" || f.status === "exported";
  return {
    flowLabel: "PI-first",
    steps: buildSteps(
      ["PI\nSent", "Collect\nPayment", "GST in\nTally", "Invoice\nSent", "Done"],
      [piSent, pmtDone, gstReady, invoiceSent, isComplete],
    ),
  };
}

function inr(n: number): string {
  return `₹${Math.round(n).toLocaleString("en-IN")}`;
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
}

function days(ms: number): number {
  return Math.max(1, Math.floor(ms / DAY_MS));
}

const INBOX_ACTION = (id: string): NextStepAction => ({
  label: "Open in Tally Inbox",
  href: `/accounting/inbox?open=${encodeURIComponent(id)}`,
});

export function statementNextStep(f: StatementFacts, now: Date = new Date()): NextStep {
  const { flowLabel, steps } = statementSteps(f);
  const stepsLeft = steps.filter((s) => s.status !== "done").length;
  const balance = Math.max(0, f.totalAmount - (f.totalPaid ?? 0));
  const party = f.partyName?.trim() || "The customer";
  const since = f.since ?? null;
  const sinceMs = since ? now.getTime() - new Date(since).getTime() : 0;

  const base = { flowLabel, steps, stepsLeft, since };
  const done = (waitingOn: string): NextStep => ({
    ...base, steps: base.steps, finished: true, actor: "nobody", waitingOn,
    youCan: "Nothing.", finishes: "Already finished.", stepsLeft: 0, late: false, ageText: null,
  });

  if (f.isVoided || f.status === "voided") return done("Nothing. This statement is voided.");
  if (f.status === "discarded") return done("Nothing. This statement was discarded.");
  if (f.writtenOff) return done("Nothing. The balance was written off.");
  if (f.gstWaived) return done("Nothing. It was recategorized as a security deposit, so no GST invoice is needed.");
  if (f.handoffState === "complete") return done("Nothing. The invoice, payment and Tally entry are all done.");

  const ourSide = (actor: Actor, waitingOn: string, youCan: string, finishes: string, action?: NextStepAction, lateAfter = OUR_SIDE_LATE_MS): NextStep => {
    const late = !!since && sinceMs > lateAfter;
    return {
      ...base, finished: false, actor, waitingOn, youCan, action, finishes, late,
      ageText: since ? `Waiting ${days(sinceMs)} day${days(sinceMs) === 1 ? "" : "s"} on ${ACTOR_LABELS[actor]}` : null,
    };
  };

  // Blockers come before the normal flow.
  if (f.cancellationRequested) {
    return ourSide("accounts", "Accounts to cancel this GST invoice in Tally and upload the credit note.",
      "Upload the credit note in the Tally Inbox.", "The credit note upload cancels the invoice.", INBOX_ACTION(f.statementId));
  }
  if (f.isHeld) {
    return ourSide("approver", `It is on hold${f.holdReason ? `: ${f.holdReason}` : "."} Nothing can be sent until the hold is released.`,
      "An admin or manager releases the hold on this statement.", "Release the hold, then the normal steps continue.");
  }
  if (f.hasDiscrepancy) {
    return ourSide("accounts", "Accounts to fix the mismatch between Tally and the CRM.",
      "Open the row in the Tally Inbox and correct it.", "The mismatch is cleared, then the normal steps continue.", INBOX_ACTION(f.statementId));
  }

  const direct = f.billingMode === "gst_direct" || !!f.piWasCancelled;
  const restAfterPayment = direct
    ? "Recording the full payment closes it."
    : "Accounts issues the GST invoice in Tally, uploads and sends it, then marks it accounted.";

  // Customer payment: late only after the due date.
  const waitingForPayment = (lead: string): NextStep => {
    let late = false;
    let ageText: string | null = null;
    if (f.dueDate) {
      const past = now.getTime() - new Date(`${f.dueDate.slice(0, 10)}T23:59:59+05:30`).getTime();
      if (past > 0) { late = true; ageText = `${days(past)} day${days(past) === 1 ? "" : "s"} past the due date`; }
      else ageText = `Due ${shortDate(f.dueDate)}`;
    }
    return {
      ...base, finished: false, actor: "customer", late, ageText,
      waitingOn: `${party} to pay ${inr(balance)}${f.dueDate ? ` (due ${shortDate(f.dueDate)})` : ""}. ${lead}`,
      youCan: direct
        ? "Record a bank payment in the Tally Inbox, or chase the customer."
        : "Send Reminder, or Record Payment if they paid by bank transfer.",
      action: direct ? INBOX_ACTION(f.statementId) : { label: "Record Payment or Send Reminder below", inThisWindow: true },
      finishes: `The payment, then: ${restAfterPayment}`,
    };
  };

  switch (f.handoffState) {
    case "pi_awaiting_payment":
      return waitingForPayment("A payment through the link is recorded by itself; a bank transfer is recorded by Accounts.");
    case "pi_paid_awaiting_gst":
    case "name_check_pending":
    case "direct_gst_requested":
      return ourSide("accounts", "Accounts to issue the GST invoice in Tally and upload it.",
        "Upload the GST invoice in the Tally Inbox.",
        direct ? "Upload, send the invoice with its link, then the customer pays." : "Upload, send the invoice, then Mark as accounted.",
        INBOX_ACTION(f.statementId));
    case "ready_to_send":
      return ourSide("accounts", direct ? "Accounts to send the GST invoice and payment link to the customer." : "Accounts to send the GST invoice to the customer.",
        "Send it from the Tally Inbox.",
        direct ? "Send, then the customer pays and the payment is recorded." : "Send, then Mark as accounted.",
        INBOX_ACTION(f.statementId));
    case "gst_sent_awaiting_payment":
      return waitingForPayment("Accounts records it in the Tally Inbox when it arrives.");
    case "gst_sent":
      return ourSide("accounts", "Accounts to enter the invoice and payment in Tally, then press Mark as accounted.",
        "Mark as accounted in the Tally Inbox.", "Mark as accounted. That is the last step.", INBOX_ACTION(f.statementId));
    case "paid_awaiting_receipt_record":
      return ourSide("accounts", "Accounts to enter the receipt in Tally, then press Mark as accounted.",
        "Mark as accounted in the Tally Inbox.", "Mark as accounted. That is the last step.", INBOX_ACTION(f.statementId));
    default:
      break;
  }

  // No handoff state yet: the statement hasn't gone out, or it's PI-first and unpaid.
  if (f.paymentStatus === "paid") {
    // Paid statements normally move to the Tally Inbox by themselves; one that
    // hasn't is unusual, so say so instead of pointing at a button that may be
    // switched off while CRM GST issuance is on standby.
    return ourSide("accounts", "Accounts to issue the GST invoice. This paid statement has no Tally Inbox step yet, which is unusual.",
      "Use Generate & Send GST Invoice below if it is switched on; otherwise ask an admin to check it.",
      "The GST invoice reaches the customer and is entered in Tally.");
  }
  if (!f.status || f.status === "draft") {
    return ourSide("billing", "Someone to review this draft and finalize it.",
      "Check the lines, then press Finalize below.",
      direct ? "Finalize; Accounts then issues the GST invoice and sends it with a payment link." : "Finalize, send the proforma, the customer pays, then Accounts does the GST invoice.",
      { label: "Finalize below", inThisWindow: true }, DRAFT_LATE_MS);
  }
  if (!direct && !f.proformaSentAt && f.status === "finalized") {
    return ourSide("billing", "Someone to send the proforma and payment link to the customer.",
      "Press Send Proforma + Payment Link below.", `The customer pays, then ${restAfterPayment}`,
      { label: "Send Proforma below", inThisWindow: true });
  }
  if (direct) {
    return ourSide("accounts", "Accounts to issue the GST invoice in Tally and upload it.",
      "Upload the GST invoice in the Tally Inbox.", "Upload, send the invoice with its link, then the customer pays.",
      INBOX_ACTION(f.statementId));
  }
  return waitingForPayment("A payment through the link is recorded by itself; a bank transfer is recorded by Accounts.");
}
