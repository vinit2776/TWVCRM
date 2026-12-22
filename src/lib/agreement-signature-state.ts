/**
 * Who has signed a case agreement. Two facts, not one status: the company
 * stamp and the customer's signed copy. Stamping used to mark the agreement
 * executed on its own, so a case went Active before the customer signed.
 */
export interface SignatureFacts {
  status?: string | null;
  stamp_reference?: string | null;
  company_stamped_at?: string | null;
  customer_signed_at?: string | null;
  leegality_status?: string | null;
}

export type SignatureState =
  | "not_signed"
  | "signed_by_us_only"
  | "signed_by_customer_only"
  | "signed_by_both";

export const SIGNATURE_STATE_LABELS: Record<SignatureState, string> = {
  not_signed: "Not signed",
  signed_by_us_only: "Signed by us only",
  signed_by_customer_only: "Signed by customer only",
  signed_by_both: "Signed by both",
};

export function companyStamped(a: SignatureFacts): boolean {
  return !!(a.company_stamped_at || a.stamp_reference);
}

export function customerSigned(a: SignatureFacts): boolean {
  return !!(a.customer_signed_at || a.leegality_status === "COMPLETED");
}

export function signatureState(a: SignatureFacts): SignatureState {
  const us = companyStamped(a);
  const them = customerSigned(a);
  if (us && them) return "signed_by_both";
  if (us) return "signed_by_us_only";
  if (them) return "signed_by_customer_only";
  return "not_signed";
}

/**
 * An agreement that an earlier version marked executed after the company stamp
 * alone. It stays as it is (never rewritten) and can still receive the
 * customer's signed copy.
 */
export function isLegacyStampOnlyExecuted(a: SignatureFacts): boolean {
  return a.status === "executed" && companyStamped(a) && !customerSigned(a);
}

/** Where a case's uploaded signed copies live in storage. */
export function signedCopyFolder(caseId: string): string {
  return `case-agreements/${caseId}/manual-signed-uploads`;
}

export const LL_MARK_EXECUTED_REFUSAL =
  "A Leave & License agreement can't be marked executed by hand. Upload the customer's signed copy, or complete e-signing.";

/** One side has signed this version and it is not executed: the file must not change under it. */
export function isHalfSigned(a: SignatureFacts): boolean {
  return a.status !== "executed" && (companyStamped(a) || customerSigned(a));
}

/** The customer's copy is on file and our stamp is still to come. */
export function isAwaitingCompanyStamp(a: SignatureFacts): boolean {
  return a.status !== "executed" && customerSigned(a) && !companyStamped(a);
}

/** The company stamp can be cancelled until the customer's copy is on file. */
export function canCancelCompanyStamp(a: SignatureFacts): boolean {
  return companyStamped(a) && !customerSigned(a);
}
