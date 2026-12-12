export type CoverStatus = "covered" | "unsure" | "not_covered";

/** open = raised, the vendor's report is not in yet. */
export type BreakdownState = "open" | "check" | "covered" | "not_covered";

interface EventLike {
  event_type: string;
  cover_status?: string | null;
  voided_at?: string | null;
}

/** null for anything that is not a live breakdown (visits, remote help, voided rows). */
export function breakdownState(ev: EventLike): BreakdownState | null {
  if (ev.event_type !== "breakdown" || ev.voided_at) return null;
  if (ev.cover_status === "covered") return "covered";
  if (ev.cover_status === "not_covered") return "not_covered";
  if (ev.cover_status === "unsure") return "check";
  return "open";
}

export const BREAKDOWN_STATE_LABEL: Record<BreakdownState, string> = {
  open: "Waiting for vendor report",
  check: "Office to confirm cover",
  covered: "Covered by AMC",
  not_covered: "Not covered: separate bill",
};

export interface BreakdownCounts { open: number; check: number; notCovered: number }

export function breakdownCounts(events: EventLike[]): BreakdownCounts {
  const out = { open: 0, check: 0, notCovered: 0 };
  for (const ev of events) {
    const s = breakdownState(ev);
    if (s === "open") out.open++;
    else if (s === "check") out.check++;
    else if (s === "not_covered") out.notCovered++;
  }
  return out;
}

export type ReportInput = { cover_status: CoverStatus; not_covered_reason?: string | null };

/** Why a vendor report can't be saved with this cover choice, or null when it can. */
export function reportCoverError(input: ReportInput): string | null {
  if (input.cover_status === "not_covered" && !input.not_covered_reason?.trim()) {
    return "Say why the AMC does not cover it";
  }
  return null;
}

/** Whether a decision on cover can still be made on this breakdown by this kind of person. */
export function canDecideNow(state: BreakdownState | null, role: string | null | undefined): boolean {
  if (!state || state === "open") return false;
  if (role === "admin" || role === "manager") return true; // may overrule an earlier answer
  return role === "office_admin" && state === "check";
}
