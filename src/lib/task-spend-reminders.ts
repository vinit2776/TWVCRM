// Where each task spend is stuck, for how long, and who should be nudged. Pure, so the daily reminder
// job and the "stuck" list on the totals page say the same thing.

import { livePettyEntries, spendState, type SpendPerson, type SpendRequest } from "@/lib/task-spend";

export const REMINDER_MODES = ["off", "dry_run", "live"] as const;
export type ReminderMode = (typeof REMINDER_MODES)[number];

/** Anything but an explicit off / live is a dry run, so a typo never sends. */
export function parseReminderMode(value: string | null | undefined): ReminderMode {
  return (REMINDER_MODES as readonly string[]).includes(value ?? "") ? (value as ReminderMode) : "dry_run";
}

export type StuckStage =
  | "approval"
  | "confirm_past"
  | "sent_back"
  | "po_to_issue"
  | "bill_to_add"
  | "bill_to_approve"
  | "bill_to_pay"
  | "petty_to_approve"
  | "claim_to_repay";

/** Whole days before the first reminder, per stage. */
export const STAGE_AFTER_DAYS: Record<StuckStage, number> = {
  approval: 1,
  confirm_past: 1,
  sent_back: 1,
  po_to_issue: 1,
  bill_to_add: 3,
  bill_to_approve: 1,
  bill_to_pay: 1,
  petty_to_approve: 1,
  claim_to_repay: 2,
};
/** An approval nobody has decided reaches the admins at this many days. */
export const APPROVAL_ADMIN_AFTER_DAYS = 2;
/** A stage older than this is no longer chased (the list still shows it). */
export const REMINDER_MAX_AGE_DAYS = 30;

export const STAGE_LABELS: Record<StuckStage, string> = {
  approval: "Approval waiting",
  confirm_past: "Past payment waiting to be confirmed",
  sent_back: "Rejected, waiting for the requester",
  po_to_issue: "Purchase order to issue",
  bill_to_add: "Vendor bill to add",
  bill_to_approve: "Vendor bill waiting for approval",
  bill_to_pay: "Vendor bill approved, to be paid",
  petty_to_approve: "Petty cash expense waiting for approval",
  claim_to_repay: "Staff claim to repay",
};

const DAY_MS = 24 * 60 * 60 * 1000;

export interface StuckRequest extends SpendRequest {
  created_at: string;
  approved_at?: string | null;
  spend_recorded_at?: string | null;
}

export interface StuckItem {
  stage: StuckStage;
  label: string;
  /** When the current wait began. */
  since: string;
  days: number;
  waitingOn: string;
  nextStep: string;
  /** People to nudge now. Empty only when nobody can act, which the list says. */
  recipients: SpendPerson[];
  /** Past the stage's quiet period, so it is worth a reminder. */
  overdue: boolean;
  /** 2 once an undecided approval has reached the admins. */
  rung: 1 | 2;
}

const later = (a: string | null | undefined, b: string | null | undefined) =>
  [a, b].filter((v): v is string => !!v).sort().pop() ?? null;

/** The stuck stage of one spend, or null when nothing is waiting on anyone. */
export function stuckItem(
  request: StuckRequest,
  ctx: { people: SpendPerson[]; threshold: number; now: Date; issueResolvedAt?: string | null }
): StuckItem | null {
  const state = spendState(request, { people: ctx.people, threshold: ctx.threshold });
  if (state.bucket === "paid" || state.bucket === "withdrawn" || !state.waitingOn) return null;

  const paidEarlier = !!request.spend_paid_on;
  const bills = request.bills ?? [];
  let stage: StuckStage;
  let since: string | null | undefined;

  if (request.status === "draft" || request.status === "submitted") {
    stage = paidEarlier ? "confirm_past" : "approval";
    since = paidEarlier ? request.spend_recorded_at ?? request.created_at : request.created_at;
  } else if (request.status === "rejected") {
    stage = "sent_back";
    since = request.approved_at ?? request.created_at;
  } else if (paidEarlier) {
    stage = "claim_to_repay";
    since = request.spend_recorded_at ?? request.created_at;
  } else if (bills.some((b) => b.approval_status !== "approved")) {
    stage = "bill_to_approve";
    since = bills.filter((b) => b.approval_status !== "approved").map((b) => b.created_at).filter(Boolean).sort()[0];
  } else if (bills.length > 0) {
    stage = "bill_to_pay";
    since = bills.map((b) => b.payment_batch_date ?? b.approved_at).filter(Boolean).sort()[0];
  } else if (livePettyEntries(request.petty).some((e) => e.status !== "approved" && !e.slip)) {
    stage = "petty_to_approve";
    since = livePettyEntries(request.petty).filter((e) => e.status !== "approved").map((e) => e.created_at).filter(Boolean).sort()[0];
  } else if (request.spend_po_required && (request.po_numbers?.length ?? 0) === 0) {
    stage = "po_to_issue";
    since = request.approved_at;
  } else {
    stage = "bill_to_add";
    // "After the work is done": the wait counts from the later of approval and resolving the task.
    since = later(request.approved_at, ctx.issueResolvedAt);
  }
  if (!since) return null;

  const days = Math.max(0, Math.floor((ctx.now.getTime() - Date.parse(since)) / DAY_MS));
  const rung: 1 | 2 = stage === "approval" && days >= APPROVAL_ADMIN_AFTER_DAYS ? 2 : 1;
  const recipients =
    rung === 2
      ? ctx.people.filter((p) => p.role === "admin" && p.id !== request.requested_by)
      : state.contacts;

  return {
    stage,
    label: STAGE_LABELS[stage],
    since,
    days,
    waitingOn: state.waitingOn,
    nextStep: state.nextStep,
    recipients,
    overdue: days >= STAGE_AFTER_DAYS[stage],
    rung,
  };
}

/** Same wording the notification and the list show, so the person sees one story. */
export function reminderText(
  item: Pick<StuckItem, "label" | "days" | "nextStep" | "rung">,
  spend: { issueNumber: string; prNumber: string; amount: number }
): { title: string; body: string } {
  const amount = `₹${spend.amount.toLocaleString("en-IN")}`;
  return {
    // The title carries the rung so a climb to the admins is a new reminder, not a repeat.
    title: `${spend.issueNumber}: ${item.label}${item.rung === 2 ? " (reminder to admin)" : ""} · ${amount}`,
    body: `${spend.prNumber} has waited ${item.days} day${item.days === 1 ? "" : "s"}. ${item.nextStep}`,
  };
}
