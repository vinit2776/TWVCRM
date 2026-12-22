/**
 * The exit, as six fixed steps: what is done, what to do now, who does it.
 * Steps 2 (sales) and 3 (floor) run side by side, so two steps can be current.
 * Pure so the order and the wording can be unit-tested.
 */
import { formatCurrency, formatDate } from "@/lib/utils";

/** GST on exit damage claims, charged on the invoice raised at step 5. */
export const EXIT_DAMAGE_GST_PERCENT = 18;

/** A step left this many days turns overdue. */
export const EXIT_STEP_OVERDUE_DAYS = 7;

export interface ExitGuideFacts {
  exitStatus: string;
  lastDay: string;
  lastDayArrived: boolean;
  salesCleared: boolean;
  claimsSubmitted: boolean;
  /** The manager sent the claims back to the floor. */
  claimsReturned: boolean;
  claimsApproved: boolean;
  /** Approved claims before GST (0 when there were none or all were waived). */
  approvedClaimsTotal: number;
  customerInformed: boolean;
  damageInvoiceRaised: boolean;
  unpaidInvoices: number;
  unbilledUsage: number;
  releasable: number;
  settlement: {
    status: string;
    refund_amount: number;
    transfer_amount: number;
    kept_amount: number;
    owed_amount: number;
    owed_invoice_reference?: string | null;
  } | null;
}

export type ExitStepKey = "complete" | "sales" | "inspect" | "verify" | "accounts" | "refund";

export interface ExitStep {
  key: ExitStepKey;
  title: string;
  /** What to do, or why it can't be done yet. */
  help: string;
  who: string;
  state: "done" | "current" | "later";
  /** Show the help even when this is not a current step. */
  showHelp: boolean;
}

/** Who does each step. Used for the steps list and for Waiting for you. */
export const EXIT_STEP_WHO: Record<ExitStepKey, string> = {
  complete: "Sales, manager or admin",
  sales: "Sales",
  inspect: "Floor Incharge",
  verify: "Manager (not whoever listed the claims)",
  accounts: "Accounts",
  refund: "Sales sends · admin approves · accounts pays",
};

export const EXIT_STEP_TITLES: Record<ExitStepKey, string> = {
  complete: "Complete the exit",
  sales: "Sales clearance",
  inspect: "Floor inspection & claims",
  verify: "Manager verifies claims",
  accounts: "Accounts: invoice & adjust",
  refund: "Refund",
};

/** Step 5 is done: damages invoiced (if any) and nothing left unpaid. */
export function accountsCleared(f: Pick<ExitGuideFacts, "claimsApproved" | "approvedClaimsTotal" | "customerInformed" | "damageInvoiceRaised" | "unpaidInvoices" | "unbilledUsage">): boolean {
  const damagesDone = f.approvedClaimsTotal <= 0 || (f.customerInformed && f.damageInvoiceRaised);
  return f.claimsApproved && damagesDone && f.unpaidInvoices <= 0 && f.unbilledUsage <= 0;
}

export function exitGuide(f: ExitGuideFacts): ExitStep[] {
  const s = f.settlement && f.settlement.status !== "returned" ? f.settlement : null;
  const sent = !!s;
  const approved = !!s && ["approved", "paid", "closed"].includes(s.status);
  const completed = f.exitStatus === "completed";

  // Only things the CRM can tell are finished hold the last step open. Applying
  // the deposit to a new contract is advice: there may not be one.
  const pending = [
    s && s.refund_amount > 0 && s.status !== "paid" && `Accounts pays the ${formatCurrency(s.refund_amount)} refund and records the UTR.`,
    s && s.owed_amount > 0 && !s.owed_invoice_reference && `Raise an invoice for the ${formatCurrency(s.owed_amount)} still owed.`,
  ].filter(Boolean);
  const advice = [
    s && s.transfer_amount > 0 && "On the other customer's new contract, press Apply pooled deposit.",
    s && s.kept_amount > 0 && "If this customer has a new contract, press Apply pooled deposit on it.",
  ].filter(Boolean);

  // An exit sent under the old flow counts its earlier steps as done.
  const salesDone = sent || f.salesCleared;
  const inspectDone = sent || (f.claimsSubmitted && !f.claimsReturned);
  const verifyDone = sent || f.claimsApproved;
  const accountsDone = sent || accountsCleared(f);
  const refundDone = approved && pending.length === 0;

  const accountsHelp = !f.claimsApproved
    ? "Opens once the manager approves the claims."
    : f.approvedClaimsTotal > 0 && !f.customerInformed
      ? `Tell the customer about the ${formatCurrency(f.approvedClaimsTotal)} of claims (plus GST), then record when and how.`
      : f.approvedClaimsTotal > 0 && !f.damageInvoiceRaised
        ? `Raise the GST invoice for the ${formatCurrency(f.approvedClaimsTotal)} of claims.`
        : f.unpaidInvoices > 0
          ? `${formatCurrency(f.unpaidInvoices)} is unpaid. Record the payment, or use the deposit against it. Using the deposit needs a second person's approval.`
          : f.unbilledUsage > 0
            ? "There is usage not yet invoiced. Raise it in Billing, under Unbilled."
            : "Nothing is outstanding.";

  const refundHelp = !sent
    ? f.settlement?.status === "returned"
      ? "The admin returned it. Change what they asked for and send it again."
      : f.releasable > 0
        ? `${formatCurrency(f.releasable)} qualifies for refund. Sales enters the bank details and sends it for approval.`
        : "Nothing is left to refund: the deposit went on dues, or is held for the customer's other contracts. Sales still sends it for approval to close the exit."
    : !approved
      ? "Waiting for an admin other than the sender to approve. No money moves until then."
      : [...pending, ...advice].join(" ") || "Nothing else to do.";

  const steps: (Omit<ExitStep, "state" | "showHelp" | "who" | "title"> & { done: boolean; open: boolean })[] = [
    {
      key: "complete",
      done: completed,
      open: true,
      help: f.lastDayArrived
        ? "Press Complete exit. Door access and WiFi stop and the seats are released at once, so have any new contract ready."
        : `Opens on the last day, ${formatDate(f.lastDay)}. To do it sooner, use Edit notice and change the last day.`,
    },
    {
      key: "sales",
      done: salesDone,
      open: true,
      help: "Confirm the customer knows the last day and how the refund works, and that there's no renewal or move. Then press Give sales clearance.",
    },
    {
      key: "inspect",
      done: inspectDone,
      open: completed,
      help: !completed
        ? "Opens once the exit is completed and the space is empty."
        : f.claimsReturned
          ? "The manager sent the claims back. Fix them and submit again."
          : "Walk the space. Add each claim with an amount, or press No claims. Then submit to the manager.",
    },
    {
      key: "verify",
      done: verifyDone,
      open: f.claimsSubmitted && !f.claimsReturned,
      help: "Check each claim and its amount. Change an amount with a reason, or send them back. Then approve.",
    },
    {
      key: "accounts",
      done: accountsDone,
      open: f.claimsApproved,
      help: accountsHelp,
    },
    {
      key: "refund",
      done: refundDone,
      open: salesDone && accountsDone,
      help: refundHelp,
    },
  ];

  return steps.map(({ done, open, ...step }) => {
    const state: ExitStep["state"] = done ? "done" : open ? "current" : "later";
    return {
      ...step,
      title: EXIT_STEP_TITLES[step.key],
      who: step.key === "refund" && s && s.transfer_amount > 0
        ? "Sales sends · an admin other than the sender approves"
        : EXIT_STEP_WHO[step.key],
      state,
      showHelp: state === "current" || (step.key === "refund" && approved),
    };
  });
}

/** Why the refund can't be sent yet. Empty means it may go. Mirrors the steps above. */
export function refundBlockers(f: Omit<ExitGuideFacts, "lastDay" | "lastDayArrived" | "releasable" | "settlement"> & { hasLiveSettlement: boolean }): string[] {
  const out: string[] = [];
  if (f.hasLiveSettlement) out.push("This exit has already been sent for approval.");
  if (f.exitStatus !== "completed") out.push("Complete the exit first (access removed on the last day).");
  if (!f.salesCleared) out.push("Sales hasn't given clearance yet.");
  if (!f.claimsSubmitted || f.claimsReturned) out.push("The Floor Incharge hasn't submitted the inspection yet.");
  else if (!f.claimsApproved) out.push("A manager hasn't approved the claims yet.");
  if (f.claimsApproved && f.approvedClaimsTotal > 0 && !f.customerInformed) out.push("Accounts hasn't recorded that the customer was told the charges.");
  if (f.claimsApproved && f.approvedClaimsTotal > 0 && !f.damageInvoiceRaised) out.push("Accounts hasn't raised the GST invoice for the claims.");
  if (f.unpaidInvoices > 0) out.push("Settle the unpaid invoices first (record a payment, or use the deposit against them).");
  if (f.unbilledUsage > 0) out.push("Invoice the unbilled usage first (Billing, Unbilled).");
  return out;
}

/** Days a step has been waiting, from when it opened. */
export function daysWaiting(since: string | null | undefined, now: Date = new Date()): number | null {
  if (!since) return null;
  return Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / 86_400_000));
}

/** The roles whose turn a current step is. The refund step depends on where the settlement is. */
export function stepOwnerRoles(key: ExitStepKey, settlementStatus: string | null): string[] {
  switch (key) {
    case "complete": return ["sales_rep", "manager", "admin"];
    case "sales": return ["sales_rep", "manager", "admin"];
    case "inspect": return ["floor_manager", "manager", "admin"];
    case "verify": return ["manager", "admin"];
    case "accounts": return ["accounts", "admin"];
    case "refund":
      return settlementStatus === "pending_approval" ? ["admin"]
        : settlementStatus === "approved" ? ["accounts", "admin"]
          : ["sales_rep", "manager", "admin"];
  }
}

/** Who a current step is waiting on, in words. */
export function stepWaitingOn(key: ExitStepKey, settlementStatus: string | null): string {
  if (key !== "refund") return EXIT_STEP_WHO[key];
  return settlementStatus === "pending_approval" ? "Admin (not the sender)"
    : settlementStatus === "approved" ? "Accounts, to pay"
      : "Sales, to send";
}

export interface ExitStepTimes {
  started_at: string;
  completed_at: string | null;
  claims_returned_at?: string | null;
  claims_submitted_at?: string | null;
  claims_approved_at?: string | null;
  settlement_changed_at?: string | null;
}

/** When a step became someone's turn, for "waiting N days". */
export function stepOpenedAt(key: ExitStepKey, t: ExitStepTimes): string {
  const latest = (...v: Array<string | null | undefined>) =>
    v.filter((x): x is string => !!x).sort().at(-1) ?? t.started_at;
  switch (key) {
    case "complete":
    case "sales": return t.started_at;
    // Never before the exit itself was opened (an exit opened after the contract ended).
    case "inspect": return latest(t.started_at, t.completed_at, t.claims_returned_at);
    case "verify": return latest(t.claims_submitted_at);
    case "accounts": return latest(t.claims_approved_at);
    case "refund": return latest(t.claims_approved_at, t.settlement_changed_at);
  }
}
