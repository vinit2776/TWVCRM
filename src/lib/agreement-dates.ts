/**
 * How a Leave & License is printed, and the date rules that go with it.
 *
 * On stamp paper or an e-stamp the agreement can't be executed before the stamp
 * was issued. Valid from is expected on or after the execution date; an earlier
 * date only warns.
 *
 * Dates are compared as YYYY-MM-DD strings, so no time zone can move a day.
 */
import { caseEndDate } from "@/lib/case-workflow";

export const PRINT_FORMATS = ["a4", "stamp", "estamp"] as const;
export type PrintFormat = (typeof PRINT_FORMATS)[number];

export const PRINT_FORMAT_LABELS: Record<PrintFormat, string> = {
  a4: "A4 paper",
  stamp: "Stamp paper",
  estamp: "E-stamp",
};

export const needsStampDate = (format: string | null | undefined) => format === "stamp" || format === "estamp";

export const CHOOSE_PRINT_FORMAT = "Choose how this agreement is printed (A4, stamp paper or e-stamp) before signing.";

export const VALID_FROM_BEFORE_EXECUTION =
  "Valid from is before the execution date. It should be the same day or later.";

const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : null);

export function checkAgreementDates(input: {
  format: string | null | undefined;
  stampIssueDate?: string | null;
  executionDate?: string | null;
  startDate?: string | null;
}): { error: string | null; warning: string | null } {
  const { format } = input;
  if (!format) return { error: CHOOSE_PRINT_FORMAT, warning: null };

  const executed = day(input.executionDate);
  if (needsStampDate(format)) {
    const issued = day(input.stampIssueDate);
    if (!issued || !executed) {
      return { error: "Enter the stamp issue date and the execution date.", warning: null };
    }
    if (executed < issued) {
      return { error: "The execution date can't be before the stamp issue date.", warning: null };
    }
  }
  const start = day(input.startDate);
  return { error: null, warning: start && executed && start < executed ? VALID_FROM_BEFORE_EXECUTION : null };
}

/**
 * The case's end date once its start moves. An end that was derived from the old
 * start follows it either way; one set otherwise (a renewal) only moves forward.
 */
export function caseEndAfterStartChange(
  current: { start_date?: string | null; end_date?: string | null; tenure_months?: number | null; tenure_extra_days?: number | null },
  newStart: string,
): string | null {
  const next = caseEndDate(newStart, current.tenure_months, current.tenure_extra_days);
  const wasDerived = current.end_date === caseEndDate(current.start_date, current.tenure_months, current.tenure_extra_days);
  if (next && (!current.end_date || wasDerived || next > current.end_date)) return next;
  return current.end_date ?? null;
}

/** Today in India, as YYYY-MM-DD. */
export function todayInIndia(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

/** The date printed on the agreement is the execution date, once one is recorded. */
export function applyExecutionDate(variables: Record<string, unknown>): void {
  const executed = day(variables.execution_date as string | null | undefined);
  if (!executed) return;
  variables.agreement_date = new Date(`${executed}T00:00:00Z`).toLocaleDateString("en-IN", {
    timeZone: "UTC", day: "numeric", month: "long", year: "numeric",
  });
}
