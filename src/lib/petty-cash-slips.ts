// Petty cash "cash slips": who may do what, and the figures every screen shows.
// Pure so the rules are unit-tested and shared by the API routes and the UI.

export const PC_SLIP_STATUSES = ["waiting_admin", "ready", "with_person", "sent", "to_repay", "cleared", "rejected", "cancelled"] as const;
export type PcSlipStatus = (typeof PC_SLIP_STATUSES)[number];
export const PC_SLIP_METHODS = ["cash", "upi", "bank_transfer"] as const;
export type PcSlipMethod = (typeof PC_SLIP_METHODS)[number];
export const PC_SLIP_METHOD_LABELS: Record<PcSlipMethod, string> = { cash: "Cash", upi: "UPI", bank_transfer: "Bank transfer" };
export const PC_LINE_KINDS = ["bill", "payment_proof", "no_bill", "return"] as const;
export type PcLineKind = (typeof PC_LINE_KINDS)[number];
export const PC_LINE_KIND_LABELS: Record<PcLineKind, string> = {
  bill: "Bill", payment_proof: "Payment proof only", no_bill: "No bill", return: "Money returned",
};
export type PcLineStatus = "draft" | "sent" | "accepted" | "sent_back";
export const PC_LINE_STATUS_LABELS: Record<PcLineStatus, string> = {
  draft: "Not sent", sent: "Not approved yet", accepted: "Approved", sent_back: "Rejected",
};
export const PC_NO_BILL_FLAG_AMOUNT = 500;

export interface PcSlipLine {
  id: string;
  slip_id: string;
  kind: PcLineKind;
  amount: number;
  description: string;
  no_bill_reason: string | null;
  return_via: "cash" | "transfer" | null;
  reference: string | null;
  status: PcLineStatus;
  review_note: string | null;
  attachment_count: number;
  head_id: string | null;
  head_name: string | null;
  /** Set when someone other than the receiver entered the line. */
  added_by_name: string | null;
  voucher_no: string | null;
  created_at: string;
  /** Who approved or rejected it, and when. */
  reviewed_by_name?: string | null;
  reviewed_at?: string | null;
  task_spend_pr_id?: string | null;
  /** A spend above the set amount, not yet approved by an admin or manager. */
  needs_approval?: boolean;
  approved_by_name?: string | null;
  approved_at?: string | null;
  /** Set on a copy made with "Use again". */
  reused_from_id: string | null;
  /** A rejected line that has already been used again. */
  reused?: boolean;
}

export interface PcHead {
  id: string;
  name: string;
  tally_ledger_name: string | null;
  is_active: boolean;
  lines: number;
}

export interface PcSlip {
  id: string;
  slip_number: string;
  person_id: string | null;
  person_name: string;
  person_phone: string | null;
  amount: number;
  purpose: string;
  method: PcSlipMethod;
  reference: string | null;
  status: PcSlipStatus;
  due_date: string;
  over_budget_by: number | null;
  created_by: string;
  created_by_name: string | null;
  given_by_name: string | null;
  given_at: string | null;
  decision_note: string | null;
  confirmed_at: string | null;
  reminded_at: string | null;
  reminder_count: number;
  /** "claim": the person paid with their own money. "box": Accounts paid straight from the box. */
  kind: "cash" | "claim" | "box";
  payback_amount: number | null;
  payback_method: PcSlipMethod | null;
  payback_reference: string | null;
  paid_back_at: string | null;
  payback_approval: "none" | "waiting" | "approved";
  payback_note: string | null;
  lines: PcSlipLine[];
}

const HANDLERS = ["admin", "accounts"];
export const canHandleCash = (role: string) => HANDLERS.includes(role);
/** The cash box is with Accounts, so only they give, count and deposit its cash. Admin approves and checks. */
export const canGiveCash = (role: string) => role === "accounts";

/** The person has the money and the slip is not finished. */
export const isOpen = (s: { status: PcSlipStatus }) => s.status === "with_person" || s.status === "sent";

const paise = (n: number) => Math.round(n * 100) / 100;
const sumWhere = (lines: PcSlipLine[], status: PcLineStatus[]) =>
  paise(lines.filter((l) => status.includes(l.status)).reduce((t, l) => t + Number(l.amount), 0));

export interface SlipFigures {
  accepted: number;
  /** Sent by the person, not yet checked by Accounts. */
  sent: number;
  /** Added but not sent. */
  draft: number;
  /** What the person still has to send. Only this can be overdue or be chased. */
  toSend: number;
  overdue: boolean;
}

export function slipFigures(s: Pick<PcSlip, "amount" | "status" | "due_date" | "lines">, today: string): SlipFigures {
  const accepted = sumWhere(s.lines, ["accepted"]);
  const sent = sumWhere(s.lines, ["sent"]);
  const draft = sumWhere(s.lines, ["draft"]);
  const toSend = isOpen(s) ? Math.max(0, paise(Number(s.amount) - accepted - sent)) : 0;
  return { accepted, sent, draft, toSend, overdue: toSend > 0 && s.due_date < today };
}

export type Decision = { ok: true } | { ok: false; reason: string };

/** Lines may be added by the person, or by Accounts/Admin for them, while the slip is open. */
export function canEditLines(role: string, userId: string, s: { person_id: string | null; status: PcSlipStatus }): Decision {
  if (!isOpen(s)) return { ok: false, reason: "This slip is not open for bills." };
  if (s.person_id === userId || canHandleCash(role)) return { ok: true };
  return { ok: false, reason: "Only the person who took the money, or Accounts, can add to this slip." };
}

export function canDecideSlip(
  role: string,
  userId: string,
  s: { status: PcSlipStatus; person_id: string | null },
): Decision {
  if (s.status !== "waiting_admin") return { ok: false, reason: "This slip is no longer waiting for a decision." };
  if (role !== "admin") return { ok: false, reason: "Only an admin can approve an amount past the monthly limit." };
  if (s.person_id === userId) return { ok: false, reason: "This money is for you, so another admin must approve it." };
  return { ok: true };
}

/** A return cannot be more than what is not yet explained. */
export function returnLimit(amount: number, lines: PcSlipLine[]): number {
  return Math.max(0, paise(Number(amount) - sumWhere(lines, ["draft", "sent", "accepted"])));
}

/** YYYY-MM-DD in India, the date every due date is compared with. */
export function todayIST(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** What the company still owes the person on an overspent slip or a claim. */
export function amountOwed(s: Pick<PcSlip, "amount" | "status" | "lines">): number {
  if (s.status !== "to_repay") return 0;
  return Math.max(0, paise(sumWhere(s.lines, ["accepted"]) - Number(s.amount)));
}

/** Accounts/admin check lines, but never on their own slip. */
export function canReview(role: string, userId: string, s: { person_id: string | null }): Decision {
  if (!canHandleCash(role)) return { ok: false, reason: "Only Accounts or Admin check bills." };
  if (s.person_id === userId) return { ok: false, reason: "This is your own spending, so someone else must check it." };
  return { ok: true };
}

/**
 * Money was handed over but the person has not tapped "Yes, I received". They cannot add or submit
 * bills without confirming (needsReceiptConfirm). A name without a login cannot tap it, so is never flagged.
 */
export function notAcknowledged(slip: Pick<PcSlip, "status" | "kind" | "person_id" | "given_at" | "confirmed_at">): boolean {
  return slip.status === "with_person" && slip.kind === "cash" && !!slip.person_id && !!slip.given_at && !slip.confirmed_at;
}

/**
 * The person holding the money must say they got it before they can add what they spent.
 * Accounts adding on their behalf cannot confirm for them, so is not asked.
 */
export function needsReceiptConfirm(
  slip: Pick<PcSlip, "kind" | "person_id" | "given_at" | "confirmed_at">,
  userId: string,
): boolean {
  return slip.kind === "cash" && slip.person_id === userId && !!slip.given_at && !slip.confirmed_at;
}

/** Who may approve a large spend. Nobody approves their own (checked against the slip). */
export const canApproveSpend = (role: string) => role === "admin" || role === "manager";

/** Mirrors the database gate (00854): money handed back and ticket spends never need it. */
export const needsSpendApproval = (
  line: { kind: string; amount: number; task_spend_pr_id?: string | null; approved_at?: string | null },
  slipKind: string, above: number,
) => slipKind !== "box" && line.kind !== "return" && line.amount > above && !line.task_spend_pr_id && !line.approved_at;

/** What the status chip says: a large spend says who it is waiting for. */
export const lineStatusLabel = (line: { status: PcLineStatus; needs_approval?: boolean }) =>
  line.status === "sent" && line.needs_approval ? "Needs admin/manager approval" : PC_LINE_STATUS_LABELS[line.status];
