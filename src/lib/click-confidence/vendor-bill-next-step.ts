/**
 * What is left on a vendor bill: Invoice in → Approved → Paid → Confirmation sent.
 *
 * Who acts (from the bill routes):
 *   - Approve, Approve Balance, Reject, release a hold: admin only.
 *   - Record a payment: Accounts or admin (office admin for cash), and only
 *     once the bill is approved and its GST is set. Done in Acc Payables.
 *
 * Late rules (owner decision, per flow):
 *   - Approval: late after 3 days from upload.
 *   - Payment: late 7 days after approval.
 *   - Confirmation to the vendor: late 2 days after the last payment.
 */
import { formatCurrency } from "@/lib/utils";
import {
  ACTOR_LABELS, buildSteps, dayWord, daysSince,
  type Actor, type NextStep, type NextStepAction,
} from "@/lib/click-confidence/next-step";

export interface VendorBillFacts {
  billId: string;
  /** pending / approved / rejected / withdrawn */
  approvalStatus: string;
  /** unpaid / partially_paid / paid */
  paymentStatus: string;
  /** Bill plus GST, less accepted deductions. */
  totalPayable: number;
  /** What is still owed. */
  remaining: number;
  createdAt?: string | null;
  approvedAt?: string | null;
  /** Latest standing payment date. */
  lastPaymentDate?: string | null;
  confirmationSent: boolean;
  /** Payment cannot be recorded until GST is set (or confirmed as zero). */
  gstSet: boolean;
  onHold?: boolean;
  holdReason?: string | null;
  /** Discount / credit-note claims still to decide before approval. */
  claimsUndecided?: boolean;
  /** Approved for less than the bill: the balance still needs an admin. */
  balanceAwaitingApproval?: boolean;
  rejectionOutcome?: string | null;
  rejectionReason?: string | null;
  hasPo?: boolean;
  withdrawnAt?: string | null;
  withdrawnReason?: string | null;
}

const APPROVE_LATE_DAYS = 3;
const PAY_LATE_DAYS = 7;
const CONFIRM_LATE_DAYS = 2;

const LABELS = ["Invoice\nin", "Approved", "Paid", "Confirmation\nsent"];

export function vendorBillNextStep(f: VendorBillFacts, now: Date = new Date()): NextStep {
  const approved = f.approvalStatus === "approved";
  const paid = f.paymentStatus === "paid";
  const steps = buildSteps(LABELS, [true, approved, approved && paid, approved && paid && f.confirmationSent]);
  const stepsLeft = steps.filter((s) => s.status !== "done").length;
  const payHref = `/accounting/vendor-payments/${f.billId}`;
  const payAction: NextStepAction = { label: "Open in Acc Payables", href: payHref };

  const base = { flowLabel: "Vendor bill", steps, stepsLeft };
  const done = (text: string, stopped = false): NextStep => ({
    ...base, finished: !stopped, stopped, actor: "nobody", waitingOn: text, youCan: "", finishes: "",
    stepsLeft: stopped ? stepsLeft : 0, since: null, late: false, ageText: null,
  });
  const open = (
    actor: Actor, waitingOn: string, youCan: string, finishes: string,
    since: string | null | undefined, lateAfterDays: number, action?: NextStepAction,
  ): NextStep => {
    const days = daysSince(since, now);
    const late = days !== null && days > lateAfterDays;
    return {
      ...base, finished: false, actor, waitingOn, youCan, action, finishes,
      since: since ?? null, late,
      ageText: days === null ? null : `Waiting ${dayWord(days)} on ${ACTOR_LABELS[actor]}`,
    };
  };

  if (f.approvalStatus === "withdrawn") {
    const when = f.withdrawnAt ? ` on ${shortDate(f.withdrawnAt)}` : "";
    const why = f.withdrawnReason ? ` (${f.withdrawnReason})` : "";
    return done(`Stopped: withdrawn${when}${why}. Nothing more happens on this bill; upload a fresh bill if one is still owed.`, true);
  }
  if (f.approvalStatus === "rejected") {
    const why = f.rejectionReason ? ` (${f.rejectionReason})` : "";
    const restart = f.rejectionOutcome === "replacement" && f.hasPo
      ? " The office admin uploads the vendor's replacement invoice to restart it."
      : " Nothing more happens on this bill.";
    return done(`Stopped: rejected${why}.${restart}`, true);
  }

  if (!approved) {
    const amount = formatCurrency(f.totalPayable);
    return f.claimsUndecided
      ? open("admin", `An admin to decide the discount and credit-note claims, then approve or reject ${amount}.`,
          "Decide each claim under Discounts & credit notes, then Approve.",
          "Approved, then Accounts pays it in Acc Payables and the vendor is sent a confirmation.",
          f.createdAt, APPROVE_LATE_DAYS)
      : open("admin", `An admin to approve or reject ${amount}. Only an admin can approve a bill.`,
          "Approve or Reject on this page.",
          "Approved, then Accounts pays it in Acc Payables and the vendor is sent a confirmation.",
          f.createdAt, APPROVE_LATE_DAYS);
  }

  if (!paid) {
    const owed = formatCurrency(f.remaining);
    const finishes = "Paid in full, then the vendor is sent a payment confirmation.";
    if (f.onHold) {
      return open("admin", `Payment is on hold${f.holdReason ? ` (${f.holdReason})` : ""}. An admin releases the hold once it's sorted.`,
        "Sort out the reason, then an admin releases the hold in Acc Payables.", finishes,
        f.approvedAt, PAY_LATE_DAYS, payAction);
    }
    if (!f.gstSet) {
      return open("accounts", "Accounts (or an admin or manager) to set the GST amount. Payment can't be recorded until it's set.",
        "Set GST amount on this page, then Record Payment in Acc Payables.", finishes,
        f.approvedAt, PAY_LATE_DAYS);
    }
    const what = f.paymentStatus === "partially_paid"
      ? `Accounts to pay the remaining ${owed} of ${formatCurrency(f.totalPayable)}.`
      : `Accounts to pay ${owed}. TDS, if any, is asked in the same form.`;
    const balanceNote = f.balanceAwaitingApproval ? " Part of the bill still needs an admin to Approve Balance." : "";
    return open("accounts", what + balanceNote, "Record Payment in Acc Payables.", finishes,
      f.approvedAt, PAY_LATE_DAYS, payAction);
  }

  if (!f.confirmationSent) {
    return open("accounts", "Accounts to send the vendor the payment confirmation (add the vendor's email first if it's missing).",
      "Press Send payment confirmation to vendor in Acc Payables.", "The confirmation email is sent.",
      f.lastPaymentDate, CONFIRM_LATE_DAYS, payAction);
  }

  return done("Paid in full and the vendor was sent the payment confirmation.");
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
}
