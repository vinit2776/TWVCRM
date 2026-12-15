/**
 * Where each problem the agreement screen reports gets fixed. Matched on the
 * wording, because the messages come back from several gates and routes.
 */
export type AgreementFixTarget = "address" | "clause" | "printing" | "documents" | "compliance" | "billing";

export interface AgreementFix {
  target: AgreementFixTarget;
  label: string;
}

const RULES: [RegExp, AgreementFix][] = [
  // A changed address needs Regenerate, which has its own button.
  [/client's address (is|has)/i, { target: "address", label: "Add the address" }],
  [/special clause (is|needs)/i, { target: "clause", label: "Go to the special clause" }],
  [/choose how this agreement is printed|stamp issue date|execution date|e-stamp certificate/i, { target: "printing", label: "Go to printing and dates" }],
  [/documents? not approved/i, { target: "documents", label: "Open documents" }],
  [/compliance checks? not passed/i, { target: "compliance", label: "Open compliance" }],
  [/no invoice number|invoice must be generated|invoice is not paid/i, { target: "billing", label: "Open billing" }],
];

export function agreementFixes(message: string | null | undefined): AgreementFix[] {
  if (!message) return [];
  return RULES.filter(([pattern]) => pattern.test(message)).map(([, fix]) => fix);
}
