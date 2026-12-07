/**
 * How a Leave & License is printed, and the date rules that go with it.
 *
 * On stamp paper or an e-stamp the agreement can't be executed before the stamp
 * was issued. A term that starts before the stamp date is legitimate (the paper
 * is often bought late), so that only warns.
 *
 * Dates are compared as YYYY-MM-DD strings, so no time zone can move a day.
 */
export const PRINT_FORMATS = ["a4", "stamp", "estamp"] as const;
export type PrintFormat = (typeof PRINT_FORMATS)[number];

export const PRINT_FORMAT_LABELS: Record<PrintFormat, string> = {
  a4: "A4 paper",
  stamp: "Stamp paper",
  estamp: "E-stamp",
};

export const needsStampDate = (format: string | null | undefined) => format === "stamp" || format === "estamp";

export const CHOOSE_PRINT_FORMAT = "Choose how this agreement is printed (A4, stamp paper or e-stamp) before signing.";

const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : null);

export function checkAgreementDates(input: {
  format: string | null | undefined;
  stampIssueDate?: string | null;
  executionDate?: string | null;
  startDate?: string | null;
}): { error: string | null; warning: string | null } {
  const { format } = input;
  if (!format) return { error: CHOOSE_PRINT_FORMAT, warning: null };
  if (!needsStampDate(format)) return { error: null, warning: null };

  const issued = day(input.stampIssueDate);
  const executed = day(input.executionDate);
  if (!issued || !executed) {
    return { error: "Enter the stamp issue date and the execution date.", warning: null };
  }
  if (executed < issued) {
    return { error: "The execution date can't be before the stamp issue date.", warning: null };
  }
  const start = day(input.startDate);
  return {
    error: null,
    warning: start && start < issued ? "The term starts before the stamp was issued. Check this is intended." : null,
  };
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
