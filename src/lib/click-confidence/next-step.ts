/**
 * Shared shape of the "what's left" bar: every record (statement, vendor bill,
 * material request, proposal, contract) builds a NextStep, and NextStepBar
 * draws it. Each record keeps its own rules in its own file.
 */

export type StepStatus = "done" | "current" | "pending";
export interface TrackerStep { label: string; status: StepStatus }

/** Who has to act now. The bar names them, so pick the narrowest one that is true. */
export type Actor =
  | "customer"
  | "vendor"
  | "accounts"
  | "billing"
  | "approver"
  | "sales_approver"
  | "admin"
  | "office_admin"
  | "procurement"
  | "requester"
  | "sales"
  | "nobody";

export const ACTOR_LABELS: Record<Actor, string> = {
  customer: "The customer",
  vendor: "The vendor",
  accounts: "Accounts",
  billing: "Accounts or Sales",
  approver: "An admin or manager",
  sales_approver: "A sales rep, manager or admin",
  admin: "An admin",
  office_admin: "The office admin",
  procurement: "Procurement",
  requester: "The requester",
  sales: "Sales",
  nobody: "Nobody",
};

export interface NextStepAction { label: string; href?: string; inThisWindow?: boolean }

export interface NextStep {
  flowLabel: string;
  steps: TrackerStep[];
  /** Nothing left: the bar shows a green line with `waitingOn` as its text. */
  finished: boolean;
  /** Stopped (rejected, withdrawn): a grey line with `waitingOn` as its text. */
  stopped?: boolean;
  /** Nothing for us to do here (running contract, spend tracked elsewhere): a blue line with `waitingOn` as its text, and `action` as a link. */
  info?: boolean;
  actor: Actor;
  /** "Now waiting on" line. */
  waitingOn: string;
  /** How to move it on, in words. */
  youCan: string;
  action?: NextStepAction;
  /** What finishes the whole record. */
  finishes: string;
  stepsLeft: number;
  since: string | null;
  late: boolean;
  /** "Waiting 3 days on Accounts" / "4 days past the due date". */
  ageText: string | null;
}

export const DAY_MS = 86_400_000;

/** Steps from done-flags: the first not-done step after a done one is current. */
export function buildSteps(labels: string[], doneFlags: boolean[]): TrackerStep[] {
  return labels.map((label, i) => {
    if (doneFlags[i]) return { label, status: "done" };
    if (i === 0 || doneFlags[i - 1]) return { label, status: "current" };
    return { label, status: "pending" };
  });
}

/** Whole days between `since` and `now`, or null with no start date. */
export function daysSince(since: string | null | undefined, now: Date): number | null {
  if (!since) return null;
  const t = new Date(since).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now.getTime() - t) / DAY_MS));
}

export function dayWord(n: number): string {
  return `${n} day${n === 1 ? "" : "s"}`;
}
