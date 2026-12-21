/**
 * What is left on a Virtual Office case addendum (change of name or entity type):
 * Drafted → Approved → Fee and signed copy → Stamped and sealed → Applied.
 *
 * The fee and the customer's signed copy can arrive in either order, so they share one step. An admin may stamp and seal
 * before the fee is in, but Apply waits for the fee (accounts' confirmation, a waiver, or an admin override), so the bar
 * keeps naming the fee until it is settled.
 *
 * Who acts (from the addendum routes):
 *   - Draft, edit, submit, upload the signed copy, send the fee link: admin, manager or sales rep.
 *   - Approve: admin, manager or sales rep (a manager cannot approve their own draft; an admin or sales rep can).
 *   - Confirm the fee: accounts or admin, from the invoice's payment report.
 *   - Stamp and seal, Apply: admin.
 *
 * Late rules: approval 2 days after it was submitted; fee and signed copy 7 days after approval; Apply 2 days after the
 * last thing it waited on.
 */
import { formatCurrency } from "@/lib/utils";
import { feeGate, feeState, feeWithGst, type FeeFacts } from "@/lib/addendum/case-addendum";
import {
  ACTOR_LABELS, dayWord, daysSince,
  type Actor, type NextStep, type TrackerStep,
} from "@/lib/click-confidence/next-step";

export interface CaseAddendumFacts {
  /** draft / pending_approval / changes_requested / approved / signed / sealed / applied / withdrawn */
  status: string;
  /** "ADD-1", for the lines. */
  ref: string;
  decisionNote?: string | null;
  /** When the current status began (the addendum's updated_at). */
  statusSince?: string | null;
  decidedAt?: string | null;
  signedCopyIn: boolean;
  fee: FeeFacts;
}

const LABELS = ["Drafted", "Approved", "Fee and\nsigned copy", "Stamped\nand sealed", "Applied"];
const FINISH = "The fee confirmed (or waived), the customer's signed copy stamped and sealed, then an admin applies the change. Nothing else on the case moves.";
const APPROVE_LATE_DAYS = 2;
const PAPERS_LATE_DAYS = 7;
const APPLY_LATE_DAYS = 2;

export function caseAddendumNextStep(f: CaseAddendumFacts, now: Date = new Date()): NextStep {
  const flowLabel = `Addendum ${f.ref}`;
  const s = f.status;
  const submitted = ["pending_approval", "approved", "signed", "sealed", "applied"].includes(s);
  const approved = ["approved", "signed", "sealed", "applied"].includes(s);
  const sealed = s === "sealed" || s === "applied";
  const applied = s === "applied";
  const gate = feeGate(f.fee);
  const feeOk = gate.open;
  const papersDone = f.signedCopyIn && feeOk;
  const done = [submitted, approved, papersDone, sealed, applied];
  const left = done.filter((d) => !d).length;

  const steps = (current: number): TrackerStep[] =>
    LABELS.map((label, i) => ({ label, status: done[i] ? "done" : i === current ? "current" : "pending" }));

  const line = (text: string, kind: "finished" | "stopped"): NextStep => ({
    flowLabel, steps: steps(-1), finished: kind === "finished", stopped: kind === "stopped",
    actor: "nobody", waitingOn: text, youCan: "", finishes: "", stepsLeft: kind === "finished" ? 0 : left,
    since: null, late: false, ageText: null,
  });
  const open = (current: number, actor: Actor, waitingOn: string, youCan: string, since: string | null | undefined, lateAfterDays: number | null): NextStep => {
    const days = daysSince(since, now);
    return {
      flowLabel, steps: steps(current), finished: false, actor, waitingOn, youCan, finishes: FINISH,
      stepsLeft: left, since: since ?? null,
      late: lateAfterDays !== null && days !== null && days > lateAfterDays,
      ageText: days === null ? null : `Waiting ${dayWord(days)} on ${ACTOR_LABELS[actor]}`,
    };
  };

  if (s === "withdrawn") return line("Stopped: this addendum was withdrawn. Nothing was changed on the case.", "stopped");
  if (applied) return line("Nothing left. The change is applied to the case; invoices from the effective date use the new details.", "finished");

  if (s === "draft" || s === "changes_requested") {
    const sentBack = s === "changes_requested";
    return open(0, "sales",
      sentBack ? `Sent back${f.decisionNote ? `: "${f.decisionNote}"` : ""}. Sales to make the changes.` : "Sales to finish the wording and submit it for approval.",
      "Fill any [bracketed] details, then Submit for approval.", f.statusSince, null);
  }
  if (s === "pending_approval") {
    return open(1, "sales_approver", "To read the wording and approve it, or send it back with a note.",
      "Approve, or Send back with what to change. A manager cannot approve their own draft.", f.statusSince, APPROVE_LATE_DAYS);
  }

  // Approved onwards: the fee and the signed copy, in either order.
  const fs = feeState(f.fee);
  const gross = formatCurrency(feeWithGst(f.fee.feeAmount));
  if (!papersDone && !sealed) {
    if (fs === "reported") {
      return open(2, "accounts", `Accounts to confirm the ${gross} name change fee the customer paid.`,
        "Open the fee invoice's payment report and confirm it, or reject it.", f.decidedAt ?? f.statusSince, PAPERS_LATE_DAYS);
    }
    if (f.fee.invoiceStatus === "draft" && f.fee.feeAmount > 0 && !f.fee.feeWaivedAt) {
      return open(2, "sales", `Sales to send the customer the ${gross} name change fee link.`,
        "Use Send payment link in the fee box: check the email and who it goes to, add a CC if needed, then send. The signed copy can come in any order.", f.decidedAt ?? f.statusSince, PAPERS_LATE_DAYS);
    }
    if (!f.signedCopyIn) {
      const feeBit = feeOk ? "" : ` The ${gross} fee is also still to come.`;
      return open(2, "sales", `Sales to get the customer's signed copy and upload it.${feeBit}`,
        "Print the PDF for the customer to sign, then upload the scan. The fee link is already sent.", f.decidedAt ?? f.statusSince, PAPERS_LATE_DAYS);
    }
    if (fs === "not_raised" || fs === "cancelled") {
      return open(2, "sales", "Sales to raise the name change fee invoice.", "Raise the fee from the fee strip, then send the customer the link.", f.decidedAt ?? f.statusSince, PAPERS_LATE_DAYS);
    }
    return open(2, "customer", `The customer to pay the ${gross} name change fee. The signed copy is in.`,
      "Send or resend the payment link, or report their payment if they paid another way. An admin can stamp and seal meanwhile.", f.decidedAt ?? f.statusSince, PAPERS_LATE_DAYS);
  }

  if (!sealed) {
    return open(3, "admin", "An admin to stamp and seal the signed copy.", "Open the addendum and use Stamp and seal. Click where the stamp goes.", f.statusSince, APPLY_LATE_DAYS);
  }

  // Sealed, not applied.
  if (!feeOk) {
    if (fs === "reported") {
      return open(2, "accounts", `Accounts to confirm the ${gross} name change fee. Apply waits for it.`, "Open the fee invoice's payment report and confirm it.", f.statusSince, PAPERS_LATE_DAYS);
    }
    return open(2, "customer", `The customer to pay the ${gross} name change fee. Apply waits for it.`,
      "Send or resend the link, report their payment, or have a manager waive the fee (an admin can also override with a reason).", f.statusSince, PAPERS_LATE_DAYS);
  }
  return open(4, "admin", "An admin to apply the change to the case.", "Open the addendum, check what will change, then Apply.", f.statusSince, APPLY_LATE_DAYS);
}
