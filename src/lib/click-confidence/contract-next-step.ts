/**
 * What's left on a contract. Two short flows:
 *
 *   Before it starts: Sent to sign → Signed → Accepted → Activated.
 *   Once it runs:     a blue "Running" line until the renewal window opens
 *                     (45 days before the end), then Renewal open → Decided →
 *                     Renewal active.
 *
 * The activation blockers are worked out on the contract page (the same values
 * that decide whether Activate is enabled) and passed in, so the bar and the
 * button can never disagree.
 */
import {
  ACTOR_LABELS, DAY_MS, daysSince, dayWord,
  type Actor, type NextStep, type NextStepAction, type TrackerStep,
} from "./next-step";

export const SIGN_LATE_DAYS = 7;
/** Accept after signing, and Activate after accepting: 2 days, or by the start date if that is sooner. */
export const ACCEPT_ACTIVATE_LATE_DAYS = 2;
export const RENEWAL_WINDOW_DAYS = 45;
export const RENEWAL_LATE_DAYS_BEFORE_END = 15;

const START_LABELS = ["Sent to\nsign", "Signed", "Accepted", "Activated"];
const RENEWAL_LABELS = ["Renewal\nopen", "Decided", "Renewal\nactive"];
const START_FINISH = "Signed, then Sales presses Accept, then Activate once nothing blocks it. After that it runs until its renewal.";
const RENEWAL_FINISH = "The renewal contract is activated, or Decline is pressed and the exit starts.";

export interface ActivationBlocker {
  actor: Actor;
  /** Reads after "Can't activate until": "the deposit is paid". */
  text: string;
}

export interface ContractFacts {
  id?: string;
  status: string;
  /** "withdrawn" for a contract ended before it ever started. */
  displayStatus: string;
  customer: string;
  createdAt?: string | null;
  sentAt?: string | null;
  acceptedAt?: string | null;
  activatedAt?: string | null;
  /** YYYY-MM-DD */
  startDate?: string | null;
  /** YYYY-MM-DD */
  endDate?: string | null;
  terminatedAt?: string | null;
  terminationReason?: string | null;
  rejectedAt?: string | null;
  /** Signed by any route: Leegality completed, a signed copy uploaded, or stamped. */
  signed: boolean;
  signedAt?: string | null;
  /** Leegality document status (COMPLETED / EXPIRED / CANCELLED / other), when one was started. */
  leegalityStatus?: string | null;
  leegalityStarted: boolean;
  /**
   * Whether Send for e-Signing is offered to this person right now (Leegality
   * switched on and a role that may start it). When false the bar never tells
   * them to press it. Defaults to true.
   */
  eSignOffered?: boolean;
  /** Why sending is blocked (a special clause awaiting approval), or null. */
  sendBlockedReason?: string | null;
  /** Only read while accepted. Empty = Activate is open. */
  activationBlockers: ActivationBlocker[];
  proposal?: { id: string; number: string | null } | null;
  renewalDeclined: boolean;
  renewalDeclinedAt?: string | null;
  renewalChild?: { id: string; number: string; status: string; createdAt?: string | null } | null;
  exitOpen: boolean;
}

function dateOnly(iso: string): Date {
  return new Date(iso.length === 10 ? `${iso}T00:00:00+05:30` : iso);
}

function shortDate(iso: string): string {
  const d = dateOnly(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
}

/** Whole days from now until the date (negative once past). */
function daysUntil(iso: string, now: Date): number {
  return Math.ceil((dateOnly(iso).getTime() - now.getTime()) / DAY_MS);
}

function steps(labels: string[], done: boolean[], current: number): TrackerStep[] {
  return labels.map((label, i) => ({ label, status: done[i] ? "done" : i === current ? "current" : "pending" }));
}

export function contractNextStep(f: ContractFacts, now: Date = new Date()): NextStep {
  const eSign = f.eSignOffered !== false;
  const s = f.status;
  const flowLabel = "Contract";

  const line = (text: string, kind: "finished" | "stopped" | "info", action?: NextStepAction, labels = START_LABELS, done: boolean[] = labels.map(() => true)): NextStep => ({
    flowLabel, steps: steps(labels, done, -1), finished: kind === "finished", stopped: kind === "stopped", info: kind === "info",
    actor: "nobody", waitingOn: text, youCan: "", action, finishes: "", stepsLeft: done.filter((d) => !d).length,
    since: null, late: false, ageText: null,
  });

  // ── Closed ────────────────────────────────────────────────────────────
  if (s === "rejected") {
    return line(`Stopped: the customer rejected this contract${f.rejectedAt ? ` on ${shortDate(f.rejectedAt)}` : ""}. Nothing more happens on it.`, "stopped", undefined, START_LABELS, [true, false, false, false]);
  }
  if (f.displayStatus === "withdrawn") {
    return line(`Stopped: withdrawn before it started${f.terminatedAt ? ` (${shortDate(f.terminatedAt)})` : ""}. Nothing more happens on it.`, "stopped", undefined, START_LABELS, [true, false, false, false]);
  }
  if (s === "terminated") {
    const reason = f.terminationReason ? ` (${f.terminationReason})` : "";
    return line(`Stopped: this contract ended${f.terminatedAt ? ` on ${shortDate(f.terminatedAt)}` : ""}${reason}. Any deposit is settled on the exit page.`, "stopped");
  }
  if (s === "renewed") {
    const c = f.renewalChild;
    return line(
      `Nothing left. Renewed${c ? ` into ${c.number}` : ""}. The renewal contract's own bar takes over from here.`,
      "finished", c ? { label: `Open ${c.number}`, href: `/contracts/${c.id}` } : undefined, RENEWAL_LABELS,
    );
  }
  if (s === "renewal_in_progress") {
    const c = f.renewalChild;
    return line(
      `Renewal under way${c ? `: ${c.number} is being made` : ""}. This contract keeps running until the renewal is activated; the renewal's own bar shows what's left.`,
      "info", c ? { label: `Open ${c.number}`, href: `/contracts/${c.id}` } : undefined, RENEWAL_LABELS, [true, true, false],
    );
  }

  // ── Running and renewal ───────────────────────────────────────────────
  if (s === "active" || s === "expired") {
    const end = f.endDate ?? null;
    if (f.renewalDeclined) {
      const when = f.renewalDeclinedAt ? ` on ${shortDate(f.renewalDeclinedAt)}` : "";
      const endPassed = !!end && daysUntil(end, now) < 0;
      const text = s === "expired"
        ? `Stopped: renewal declined${when}, and it ended${end ? ` on ${shortDate(end)}` : ""}. Any deposit is settled on the exit page.`
        : endPassed
          ? `Renewal declined${when}, and its end date (${shortDate(end!)}) has passed. It closes when the exit is finished on the exit page.`
          : `Running until ${end ? shortDate(end) : "its end date"}. Renewal declined${when}, so it ends then; the exit is handled on the exit page.`;
      const exitLink: NextStepAction | undefined = f.exitOpen && f.id ? { label: "Open the exit", href: `/contracts/${f.id}/exit` } : undefined;
      return line(text, s === "expired" ? "stopped" : "info", exitLink, RENEWAL_LABELS, [true, true, false]);
    }
    if (s === "expired" && f.exitOpen) {
      return line(`Stopped: it ended${end ? ` on ${shortDate(end)}` : ""} and the exit is open. Any deposit is settled on the exit page.`, "stopped", undefined, RENEWAL_LABELS, [true, true, false]);
    }
    const left = end ? daysUntil(end, now) : null;
    if (s === "active" && (left === null || left > RENEWAL_WINDOW_DAYS)) {
      const opens = end ? shortDate(new Date(dateOnly(end).getTime() - RENEWAL_WINDOW_DAYS * DAY_MS).toISOString()) : null;
      return line(
        end
          ? `Running. Ends ${shortDate(end)}. Renewal opens ${opens} (${RENEWAL_WINDOW_DAYS} days before the end). Nothing to do until then.`
          : "Running. It has no end date, so there is nothing to do.",
        "info",
      );
    }
    const done = [true, false, false];
    return {
      flowLabel: "Renewal", steps: steps(RENEWAL_LABELS, done, 1), finished: false, actor: "sales",
      waitingOn: s === "expired"
        ? "Sales to decide: renew it, or Decline and start the exit. It has already ended."
        : "Sales to decide: renew, extend or let it end.",
      youCan: "Press Renew, Extend or Decline in the Renewal card.",
      finishes: RENEWAL_FINISH, stepsLeft: 2, since: null,
      late: left === null || left <= RENEWAL_LATE_DAYS_BEFORE_END,
      ageText: left === null ? null
        : left > 0 ? `ends in ${dayWord(left)} (${shortDate(end!)})`
        : left === 0 ? `ends today`
        : `ended ${dayWord(-left)} ago (${shortDate(end!)})`,
    };
  }

  // ── Before it starts ──────────────────────────────────────────────────
  const accepted = s === "accepted";
  const sent = s !== "draft" || f.signed;
  // Accepted without a signed copy happens (staff accept on the customer's word),
  // so Signed is only ticked when a signed copy really exists.
  const done = [sent, f.signed, accepted, false];
  const left = done.filter((d) => !d).length;

  /** Late after `days` from `since`, or once the start date has passed if that is sooner. */
  const open = (
    current: number, actor: Actor, waitingOn: string, youCan: string,
    since: string | null | undefined, lateAfterDays: number | null, startCounts: boolean, action?: NextStepAction,
  ): NextStep => {
    const days = daysSince(since, now);
    const pastStart = startCounts && !!f.startDate && daysUntil(f.startDate, now) < 0;
    return {
      flowLabel, steps: steps(START_LABELS, done, current), finished: false, actor, waitingOn, youCan, action,
      finishes: START_FINISH, stepsLeft: left, since: since ?? null,
      late: (lateAfterDays !== null && days !== null && days > lateAfterDays) || pastStart,
      ageText: days === null ? null : `Waiting ${dayWord(days)} on ${ACTOR_LABELS[actor]}`,
    };
  };

  if (s === "draft") {
    if (f.signed) {
      return open(2, "approver", "An admin or manager to press Mark Accepted (Signed). A signed copy is already attached.",
        "Press Mark Accepted (Signed).", f.signedAt ?? f.createdAt, ACCEPT_ACTIVATE_LATE_DAYS, true);
    }
    if (f.sendBlockedReason) {
      return open(0, "approver", `Sending is blocked: ${f.sendBlockedReason}`,
        "Get the special clause approved. Then send it for signing.", f.createdAt, null, false);
    }
    return open(0, "sales", "Sales to send the agreement to the customer for signing.",
      eSign ? "Press Send for e-Signing, or Send Agreement to email it." : "Press Send Agreement to email it.",
      f.createdAt, null, false);
  }

  if (s === "sent" || s === "viewed") {
    if (!f.signed) {
      const ls = (f.leegalityStatus ?? "").toUpperCase();
      if (f.leegalityStarted && (ls === "EXPIRED" || ls === "CANCELLED")) {
        if (!eSign) {
          return open(1, "sales", `Sales to get it signed another way. The Leegality request is ${ls.toLowerCase()} and e-signing is off.`,
            "Press Email to send the agreement, then upload the signed copy when it comes back.", f.sentAt, SIGN_LATE_DAYS, false);
        }
        return open(1, "sales", `Sales to send it for e-signing again. The Leegality request is ${ls.toLowerCase()}.`,
          "Press Send for e-Signing again in the E-Signing card.", f.sentAt, SIGN_LATE_DAYS, false);
      }
      if (f.leegalityStarted) {
        return open(1, "customer", `${f.customer} to sign in Leegality. Signing is recorded by itself.`,
          "Remind them, or send the signing link again from the E-Signing card.", f.sentAt, SIGN_LATE_DAYS, false);
      }
      return open(1, "customer", `${f.customer} to sign the agreement that was emailed to them.`,
        eSign
          ? "When the signed copy comes back, upload it on this page. Or press Send for e-Signing."
          : "When the signed copy comes back, upload it on this page.",
        f.sentAt, SIGN_LATE_DAYS, false);
    }
    return open(2, "sales", "Sales to press Accept. The customer has already signed.",
      "Press Accept.", f.signedAt ?? f.sentAt, ACCEPT_ACTIVATE_LATE_DAYS, true);
  }

  if (accepted) {
    const unsigned = f.signed ? "" : " Upload the signed copy too: WiFi vouchers stay blocked until it is attached.";
    const proposalLink: NextStepAction | undefined = f.proposal
      ? { label: `Open ${f.proposal.number ?? "the proposal"}`, href: `/proposals/${f.proposal.id}` }
      : undefined;
    if (f.activationBlockers.length > 0) {
      const first = f.activationBlockers[0];
      const list = f.activationBlockers.map((b) => b.text).join("; ");
      return open(3, first.actor, `Can't activate until ${list}.`,
        `Clear what's listed under Activate at the top of this page. Then press Activate.${unsigned}`,
        f.acceptedAt, ACCEPT_ACTIVATE_LATE_DAYS, true, proposalLink);
    }
    return open(3, "sales", "Sales (an admin, manager or sales rep) to press Activate. Nothing blocks it.",
      `Press Activate. Billing starts from the start date.${unsigned}`, f.acceptedAt, ACCEPT_ACTIVATE_LATE_DAYS, true);
  }

  return line(`Stopped: this contract is ${s.replace(/_/g, " ")}.`, "stopped");
}
