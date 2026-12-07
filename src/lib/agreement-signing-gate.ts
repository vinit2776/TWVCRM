import type { SupabaseClient } from "@supabase/supabase-js";
import { loadInvoiceFields } from "@/lib/case-invoice-ref";
import { companyStamped, customerSigned, type SignatureFacts } from "@/lib/agreement-signature-state";

/**
 * A Leave & License is not signed until its case has an invoice number, and the
 * agreement being signed quotes that number.
 *
 * Postpaid partner cases are left out until they get a per-case invoice;
 * requiring one now would stop all their signing.
 */
export const NO_INVOICE_NUMBER =
  "This case has no invoice number yet. Raise the case invoice (for GST Direct, upload the GST invoice) before signing.";

export function invoiceGateDecision(input: {
  /** One side has already signed, which fixes what the agreement says. */
  signatureStarted: boolean;
  postpaid: boolean;
  liveNumber: string | null;
  /** What the agreement quotes. Undefined for agreements prepared before this was recorded. */
  quotedNumber: string | null | undefined;
  /** The action draws the PDF again with the live number. */
  redraws: boolean;
}): string | null {
  const { signatureStarted, postpaid, liveNumber, quotedNumber, redraws } = input;
  if (postpaid || signatureStarted) return null;
  if (!liveNumber) return NO_INVOICE_NUMBER;
  if (redraws || quotedNumber === undefined || quotedNumber === liveNumber) return null;
  return quotedNumber
    ? `This agreement quotes invoice ${quotedNumber}, but the case's invoice is now ${liveNumber}. Regenerate the agreement.`
    : `This agreement was prepared before invoice ${liveNumber} existed. Regenerate the agreement.`;
}

async function isPostpaidCase(db: SupabaseClient, caseId: string): Promise<boolean> {
  const { data, error } = await db
    .from("cases")
    .select("aggregator_id, aggregator:aggregators!cases_aggregator_id_fkey(billing_method)")
    .eq("id", caseId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the case: ${error.message}`);
  const aggregator = data?.aggregator as unknown as { billing_method?: string } | null;
  return !!data?.aggregator_id && aggregator?.billing_method === "postpaid";
}

type GatedAgreement = SignatureFacts & { variables?: unknown };

/** The reason signing must not go ahead, or null. */
export async function agreementInvoiceGate(
  db: SupabaseClient,
  caseId: string,
  agreement: GatedAgreement,
  options: { redraws?: boolean } = {},
): Promise<string | null> {
  if (companyStamped(agreement) || customerSigned(agreement)) return null;
  if (await isPostpaidCase(db, caseId)) return null;
  const { invoice_ref_number: liveNumber } = await loadInvoiceFields(db, caseId);
  return invoiceGateDecision({
    signatureStarted: false,
    postpaid: false,
    liveNumber,
    quotedNumber: (agreement.variables as { invoice_ref_number?: string | null } | null)?.invoice_ref_number,
    redraws: !!options.redraws,
  });
}

/** For an executed agreement: say if its invoice has since changed. Nothing is blocked. */
export async function executedInvoiceWarning(
  db: SupabaseClient,
  caseId: string,
  agreement: { variables?: unknown },
): Promise<string | null> {
  const quoted = (agreement.variables as { invoice_ref_number?: string | null } | null)?.invoice_ref_number;
  if (!quoted) return null;
  const { invoice_ref_number: live } = await loadInvoiceFields(db, caseId);
  if (live === quoted) return null;
  return live
    ? `This executed agreement quotes invoice ${quoted}, but the case's invoice is now ${live}.`
    : `This executed agreement quotes invoice ${quoted}, which is no longer on the case.`;
}
