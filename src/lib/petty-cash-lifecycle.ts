// Where one cash slip or claim stands: its steps, whose turn it is, and what happens next.
// Pure so every case is unit-tested; the strip on the slip card only draws it.

import { amountOwed, slipFigures, type PcSlip } from "@/lib/petty-cash-slips";
import { formatCurrency, formatDate } from "@/lib/utils";

export interface LifeStep {
  label: string;
  who: string;
  detail?: string;
  state: "done" | "current" | "later" | "missed";
}

/** "you" = the reader acts next, "wait" = someone else does, "back" = returned to be fixed. */
export type LifeTurn = "you" | "wait" | "back" | "done";

export interface Lifecycle {
  steps: LifeStep[];
  turn: LifeTurn;
  next: string;
  /** The next thing to do is for the reader to say they got the money. */
  confirmNow: boolean;
}

type Key = "admin" | "given" | "confirm" | "add" | "submit" | "check" | "payback" | "closed" | "tally";

/** `handler`: Accounts/Admin reading someone else's slip. Null for slips with no steps to follow. */
export function slipLifecycle(slip: PcSlip, handler: boolean, today: string): Lifecycle | null {
  if (slip.kind === "box" || slip.status === "rejected" || slip.status === "cancelled") return null;
  const claim = slip.kind === "claim";
  const f = slipFigures(slip, today);
  const person = slip.person_name.split(" ")[0];
  const sentBack = slip.lines.filter((l) => l.status === "sent_back");
  const drafts = slip.lines.filter((l) => l.status === "draft");
  const unposted = slip.lines.filter((l) => l.status === "accepted" && !l.voucher_no);
  const owed = amountOwed(slip);
  const repays = slip.status === "to_repay" || !!slip.paid_back_at || claim;

  const keys: Key[] = [];
  if (!claim) {
    if (slip.status === "waiting_admin" || slip.over_budget_by) keys.push("admin");
    keys.push("given", "confirm");
  }
  keys.push("add", "submit", "check");
  keys.push(repays ? "payback" : "closed");
  if (handler) keys.push("tally");

  // Where it is now. `keys.length` means finished.
  let at: Key | null = null;
  let turn: LifeTurn = "done";
  let next = "";
  const waitFor = (mine: boolean): LifeTurn => (mine ? "you" : "wait");

  if (slip.status === "waiting_admin") {
    at = "admin"; turn = "wait";
    next = "Past this month's limit, so an admin has to approve before the money is given.";
  } else if (slip.status === "ready") {
    at = "given"; turn = waitFor(handler);
    next = handler ? `Approved. Hand the money to ${person} and record it.` : "Approved. Collect the money from Accounts.";
  } else if (slip.status === "with_person" || slip.status === "sent") {
    if (sentBack.length) {
      at = "submit"; turn = handler ? "wait" : "back";
      const first = sentBack[0];
      next = `"${first.description} ${formatCurrency(first.amount)}" was sent back${first.review_note ? `: ${first.review_note}` : ""}. ${
        handler ? `Waiting for ${person} to fix it.` : "Fix it and submit again."}`;
    } else if (drafts.length) {
      at = "submit"; turn = waitFor(!handler);
      const what = `${drafts.length} item${drafts.length === 1 ? "" : "s"} (${formatCurrency(f.draft)})`;
      next = handler ? `${person} has not submitted ${what}.` : `${what} not with Accounts yet. Press Submit below.`;
    } else if (!claim && !slip.confirmed_at && !slip.lines.length && slip.person_id) {
      at = "confirm"; turn = waitFor(!handler);
      next = handler
        ? `${person} has not confirmed receiving ${formatCurrency(slip.amount)}. Ask them to open Petty Cash → My spends and tap "Yes, I received".`
        : "Did you get this money? Confirm it, or add your first spend (that confirms it too).";
    } else if (claim ? !slip.lines.length : f.toSend > 0) {
      at = "add"; turn = waitFor(!handler);
      const due = f.overdue ? `This was due ${formatDate(slip.due_date)}.` : `Submit by ${formatDate(slip.due_date)}.`;
      if (claim) next = handler ? `Waiting for ${person} to add what they paid for.` : "Add what you paid for, with a photo of the bill.";
      else {
        const withAccounts = f.sent > 0 ? ` ${formatCurrency(f.sent)} is already with Accounts.` : "";
        next = handler
          ? `Waiting for bills for ${formatCurrency(f.toSend)} from ${person}. ${due}${withAccounts}`
          : `Add what you spent the other ${formatCurrency(f.toSend)} on, or return it. ${due}${withAccounts}`;
      }
    } else {
      at = "check"; turn = waitFor(handler);
      next = handler
        ? "Open To check: accept each line under a head, or send it back."
        : "Nothing to do. Accounts is checking what you submitted.";
    }
  } else if (slip.status === "to_repay") {
    at = "payback"; turn = waitFor(handler && slip.payback_approval !== "waiting");
    if (slip.payback_approval === "waiting") next = `Paying back ${formatCurrency(owed)} is past the monthly limit, so it is waiting for an admin.`;
    else next = handler ? `Pay ${person} back ${formatCurrency(owed)} from Acc Payables.` : `Accounts will pay you back ${formatCurrency(owed)}.`;
  } else if (handler && unposted.length) {
    at = "tally"; turn = "you";
    next = "Accepted. Enter it in Tally and record the voucher number.";
  } else {
    next = "All accounted for. Nothing more to do.";
  }

  const index = at ? keys.indexOf(at) : keys.length;
  const staff: Record<Key, [string, string]> = {
    admin: ["Admin approves", "Admin"], given: ["Money given", "Accounts"], confirm: ["You confirm", "You"],
    add: [claim ? "Add what you paid" : "Add spends", "You"], submit: ["Submit", "You"],
    check: ["Accounts checks", "Accounts"], payback: ["Paid back to you", "Accounts"], closed: ["Closed", ""], tally: ["", ""],
  };
  const desk: Record<Key, [string, string]> = {
    admin: ["Admin approves", "Admin"], given: ["Money given", "You"], confirm: ["Staff confirms", "Staff"],
    add: ["Spends added", "Staff"], submit: ["Submitted", "Staff"], check: ["You check", "You"],
    payback: ["Paid back", "You"], closed: ["Closed", ""], tally: ["Posted in Tally", "You"],
  };
  const detail: Partial<Record<Key, string>> = {
    given: slip.given_at ? formatDate(slip.given_at) : undefined,
    confirm: slip.confirmed_at ? formatDate(slip.confirmed_at) : undefined,
    add: !claim && f.accepted + f.sent + f.draft > 0 ? `${formatCurrency(f.accepted + f.sent + f.draft)} of ${formatCurrency(slip.amount)}` : undefined,
    payback: slip.paid_back_at ? formatDate(slip.paid_back_at) : undefined,
  };

  const steps: LifeStep[] = keys.map((k, i) => {
    const [label, who] = (handler ? desk : staff)[k];
    let state: LifeStep["state"] = i < index ? "done" : i === index ? "current" : "later";
    // Accounts can add and submit for someone, which leaves the receipt unconfirmed.
    const missed = k === "confirm" && state === "done" && !slip.confirmed_at;
    if (missed) state = "missed";
    return { label, who, detail: missed ? "not confirmed" : detail[k], state };
  });

  return { steps, turn, next, confirmNow: at === "confirm" && !handler };
}
