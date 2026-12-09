/**
 * The exit, as one ordered list: what is done, what to do now, who does it.
 * Pure so the order and the wording can be unit-tested.
 */
import { formatCurrency, formatDate } from "@/lib/utils";

export interface ExitGuideFacts {
  exitStatus: string;
  lastDay: string;
  lastDayArrived: boolean;
  inspectionDone: boolean;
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

export type ExitStepKey = "complete" | "inspect" | "dues" | "release" | "approve" | "finish";

export interface ExitStep {
  key: ExitStepKey;
  title: string;
  /** What to do, or why it can't be done yet. */
  help: string;
  who: string;
  state: "done" | "current" | "later";
  /** Show the help even when this is not the current step. */
  showHelp: boolean;
}

export function exitGuide(f: ExitGuideFacts): ExitStep[] {
  const s = f.settlement && f.settlement.status !== "returned" ? f.settlement : null;
  const sent = !!s;
  const approved = !!s && ["approved", "paid", "closed"].includes(s.status);

  // Only things the CRM can tell are finished hold the last step open. Applying
  // the deposit to a new contract is advice: there may not be one.
  const pending = [
    s && s.refund_amount > 0 && s.status !== "paid" && `Accounts pays the ${formatCurrency(s.refund_amount)} refund and records it.`,
    s && s.owed_amount > 0 && !s.owed_invoice_reference && `Raise an invoice for the ${formatCurrency(s.owed_amount)} still owed.`,
  ].filter(Boolean);
  const advice = [
    s && s.transfer_amount > 0 && "On the other customer's new contract, press Apply pooled deposit.",
    s && s.kept_amount > 0 && "If this customer has a new contract, press Apply pooled deposit on it.",
  ].filter(Boolean);
  const finishHelp = [...pending, ...advice].join(" ") || "Nothing else to do.";

  const steps: (Omit<ExitStep, "state" | "showHelp"> & { done: boolean })[] = [
    {
      key: "complete",
      title: "Complete the exit",
      who: "Admin or manager",
      done: f.exitStatus === "completed",
      help: f.lastDayArrived
        ? "Press Complete exit. Door access and WiFi stop and the seats are released at once, so have any new contract ready."
        : `Opens on the last day, ${formatDate(f.lastDay)}. To do it sooner, use Edit notice and change the last day.`,
    },
    {
      key: "inspect",
      title: "Inspect the area",
      who: "Floor manager, sales or manager",
      done: f.inspectionDone,
      help: "Add any damage or extra charges, then press Mark inspection done.",
    },
    {
      key: "dues",
      title: "Clear what the customer owes",
      who: "Accounts",
      done: sent || (f.unpaidInvoices <= 0 && f.unbilledUsage <= 0),
      help: f.unpaidInvoices > 0
        ? `${formatCurrency(f.unpaidInvoices)} of invoices is unpaid. Record the payment, or use the deposit against them below.`
        : f.unbilledUsage > 0
          ? "There is usage not yet invoiced. Raise it in Billing, under Unbilled."
          : "Nothing is outstanding.",
    },
    {
      key: "release",
      title: "Decide where the deposit goes",
      who: "Sales, manager or admin",
      done: sent,
      help: f.settlement?.status === "returned"
        ? "The admin returned it. Change what they asked for and send it again."
        : `${formatCurrency(f.releasable)} can be released. Keep it, refund it or move it to another customer, then send for approval.`,
    },
    {
      key: "approve",
      title: "Admin approves",
      who: s && s.transfer_amount > 0 ? "An admin other than the sender" : "Admin",
      done: approved,
      help: "No money moves until this is approved.",
    },
    {
      key: "finish",
      title: "Finish",
      who: s && s.refund_amount > 0 ? "Accounts" : "Sales",
      done: approved && pending.length === 0,
      help: finishHelp,
    },
  ];

  const currentIndex = steps.findIndex((step) => !step.done);
  return steps.map(({ done, ...step }, i) => ({
    ...step,
    state: i === currentIndex ? "current" : done ? "done" : "later",
    showHelp: i === currentIndex || (step.key === "finish" && approved),
  }));
}
