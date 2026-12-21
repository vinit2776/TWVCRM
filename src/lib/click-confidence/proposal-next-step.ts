/**
 * What is left on a proposal: Sent → Opened → Deposit paid → First invoice paid → Contract made.
 *
 * The deposit and the first invoice are separate payments and can arrive in
 * either order, and Sales can make the contract once the deposit is in, so the
 * steps are ticked independently. The bar asks for the earliest one not done.
 *
 * Who acts (from the proposal routes):
 *   - Send, deposit request, first invoice: admin, manager, sales rep,
 *     coordinator or accounts.
 *   - Accept: admin, manager, sales rep or coordinator.
 *   - Create Contract: admin, manager or sales rep.
 *   - A payment through the link is recorded by itself; a bank transfer is
 *     recorded on this page.
 *
 * Late rules (owner decision):
 *   - Customer opens it: 3 days after it was sent.
 *   - Deposit paid: 7 days after it was asked for.
 *   - First invoice paid: 7 days after it was sent.
 *   - Contract made: 2 days after the last of the two payments.
 */
import { formatCurrency } from "@/lib/utils";
import {
  ACTOR_LABELS, dayWord, daysSince,
  type Actor, type NextStep, type NextStepAction, type TrackerStep,
} from "@/lib/click-confidence/next-step";

export interface ProposalFacts {
  /** draft / sent / viewed / accepted / rejected / expired / superseded */
  status: string;
  customer: string;
  createdAt?: string | null;
  sentAt?: string | null;
  viewedAt?: string | null;
  acceptedAt?: string | null;
  rejectionReason?: string | null;
  supersededBy?: string | null;
  withdrawalReason?: string | null;
  /** Money received before it was withdrawn, owed back. */
  withdrawnRefundDue?: number | null;
  /** pending / paid / not_required */
  depositStatus?: string | null;
  /** What is still to collect: required deposit less any credit. */
  depositToCollect: number;
  depositRequestedAt?: string | null;
  depositPaidAt?: string | null;
  /** pending / paid */
  firstInvoiceStatus?: string | null;
  firstInvoiceSentAt?: string | null;
  firstInvoicePaidAt?: string | null;
  /** Left to pay on the first invoice, when part has arrived. */
  firstInvoiceBalance?: number | null;
  firstInvoiceReceived?: number | null;
  contract?: { id: string; number: string | null; createdAt?: string | null } | null;
}

const OPEN_LATE_DAYS = 3;
const DEPOSIT_LATE_DAYS = 7;
const INVOICE_LATE_DAYS = 7;
const CONTRACT_LATE_DAYS = 2;

const LABELS = ["Sent", "Opened", "Deposit\npaid", "First invoice\npaid", "Contract\nmade"];
const FINISH = "The deposit and first invoice paid, then Sales makes the contract. The contract's own bar takes over from there.";

function steps(done: boolean[], current: number): TrackerStep[] {
  return LABELS.map((label, i) => ({ label, status: done[i] ? "done" : i === current ? "current" : "pending" }));
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
}

export function proposalNextStep(f: ProposalFacts, now: Date = new Date()): NextStep {
  const s = f.status;
  const flowLabel = "Proposal";
  const sent = s !== "draft";
  const depositDone = f.depositStatus === "paid" || f.depositStatus === "not_required" || f.depositToCollect <= 0;
  const invoiceDone = f.firstInvoiceStatus === "paid";
  // Opening is only recorded when the customer clicks the email link. Once the
  // deal has moved past it (accepted, paid, or Sales has asked for money),
  // chasing an open helps no one, so count it as done.
  const opened = !!f.viewedAt || ["viewed", "accepted"].includes(s) || !!f.acceptedAt
    || f.depositStatus === "paid" || invoiceDone || (f.firstInvoiceReceived ?? 0) > 0
    || !!f.depositRequestedAt || !!f.firstInvoiceSentAt;
  const contractDone = !!f.contract;
  const done = [sent, opened, depositDone, invoiceDone, contractDone];
  const left = done.filter((d) => !d).length;

  const line = (text: string, kind: "finished" | "stopped", action?: NextStepAction): NextStep => ({
    flowLabel, steps: steps(done, -1), finished: kind === "finished", stopped: kind === "stopped",
    actor: "nobody", waitingOn: text, youCan: "", action, finishes: "", stepsLeft: kind === "finished" ? 0 : left,
    since: null, late: false, ageText: null,
  });
  const open = (
    current: number, actor: Actor, waitingOn: string, youCan: string,
    since: string | null | undefined, lateAfterDays: number | null, action?: NextStepAction,
  ): NextStep => {
    const days = daysSince(since, now);
    return {
      flowLabel, steps: steps(done, current), finished: false, actor, waitingOn, youCan, action, finishes: FINISH,
      stepsLeft: left, since: since ?? null,
      late: lateAfterDays !== null && days !== null && days > lateAfterDays,
      ageText: days === null ? null : `Waiting ${dayWord(days)} on ${ACTOR_LABELS[actor]}`,
    };
  };
  const contractLink: NextStepAction | undefined = f.contract
    ? { label: `Open ${f.contract.number ?? "the contract"}`, href: `/contracts/${f.contract.id}` }
    : undefined;

  if (s === "superseded") {
    return line("Stopped: replaced by a newer revision, and its payment links are cancelled. Follow the latest revision instead.", "stopped",
      f.supersededBy ? { label: "Open the latest revision", href: `/proposals/${f.supersededBy}` } : undefined);
  }
  if (s === "withdrawn") {
    const refund = Number(f.withdrawnRefundDue || 0);
    return line(
      `Stopped: withdrawn${f.withdrawalReason ? ` (${f.withdrawalReason})` : ""}. Its payment links are cancelled and it can't be revived; make a new proposal if needed.` +
        (refund > 0 ? ` ₹${refund.toLocaleString("en-IN")} received on it must be refunded by Accounts.` : ""),
      "stopped",
    );
  }
  if (s === "rejected") {
    return line(`Stopped: rejected${f.rejectionReason ? ` (${f.rejectionReason})` : ""}. Nothing more happens on it.`, "stopped");
  }
  if (s === "expired" && !contractDone) {
    return line("Stopped: this proposal expired. Make a new one or revise it to carry on.", "stopped");
  }
  // Any other status (older data holds "withdrawn" and "declined") is closed: don't guess a next step.
  if (!["draft", "sent", "viewed", "accepted", "expired"].includes(s)) {
    return line(`Stopped: this proposal is ${s.replace(/_/g, " ")}. Nothing more happens on it.`, "stopped");
  }

  if (depositDone && invoiceDone && contractDone) {
    const when = f.contract?.createdAt ? ` on ${shortDate(f.contract.createdAt)}` : "";
    const which = f.contract?.number ? `Contract ${f.contract.number}` : "A contract";
    return line(`Nothing left. ${which} was made from this proposal${when}.`, "finished", contractLink);
  }

  if (!sent) {
    return open(0, "sales", "Sales to send the proposal to the customer.",
      "Send it from Email, then Send Proposal.", f.createdAt, null);
  }
  if (!opened) {
    return open(1, "customer", `${f.customer} to open the proposal email.`,
      "Resend it from Email, or call them. Opening is recorded by itself.", f.sentAt, OPEN_LATE_DAYS);
  }

  if (!depositDone) {
    const amount = formatCurrency(f.depositToCollect);
    if (!f.depositRequestedAt) {
      return open(2, "sales", `Sales or Accounts to ask for the ${amount} deposit.`,
        "Email, then Security Deposit Request. It sends the payment link.", f.viewedAt ?? f.sentAt, DEPOSIT_LATE_DAYS);
    }
    return open(2, "customer",
      `${f.customer} to pay the ${amount} deposit. A payment through the link is recorded by itself; a bank transfer is recorded on this page.`,
      "Resend the deposit email, or record the bank transfer if they paid that way.", f.depositRequestedAt, DEPOSIT_LATE_DAYS);
  }

  if (!invoiceDone) {
    if (!f.firstInvoiceSentAt) {
      return open(3, "sales", "Sales or Accounts to send the first month's proforma invoice.",
        "Email, then Proforma Invoice — First Month.", f.depositPaidAt ?? f.viewedAt ?? f.sentAt, INVOICE_LATE_DAYS);
    }
    const part = f.firstInvoiceReceived && f.firstInvoiceReceived > 0 && f.firstInvoiceBalance && f.firstInvoiceBalance > 0
      ? ` ${formatCurrency(f.firstInvoiceReceived)} has arrived; ${formatCurrency(f.firstInvoiceBalance)} is left.`
      : "";
    return open(3, "customer",
      `${f.customer} to pay the first month's invoice.${part} A payment through the link is recorded by itself; a bank transfer is recorded on this page.`,
      "Resend the invoice, or record the payment if they paid by transfer.", f.firstInvoiceSentAt, INVOICE_LATE_DAYS);
  }

  // Both payments in. Paying through the links accepts the proposal by itself;
  // a payment recorded by hand may leave it unaccepted.
  const paidAt = [f.depositPaidAt, f.firstInvoicePaidAt].filter((d): d is string => !!d).sort().pop() ?? null;
  if (s !== "accepted") {
    return open(4, "sales", "Sales to press Accept. Both payments are in.",
      "Press Accept. Then Create Contract.", paidAt, CONTRACT_LATE_DAYS);
  }
  return open(4, "sales", "Sales (an admin, manager or sales rep) to make the contract. Both payments are in.",
    "Press Create Contract.", paidAt, CONTRACT_LATE_DAYS);
}
