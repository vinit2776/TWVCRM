import type { SupabaseClient } from "@supabase/supabase-js";
import { pendingBeforeStamp } from "@/lib/agreement-readiness";
import { checkVoExecutionPaymentGate } from "@/lib/vo-execution-gate";
import { agreementPrintGate } from "@/lib/agreement-print-gate";
import { agreementInvoiceGate } from "@/lib/agreement-signing-gate";
import { companyStamped, customerSigned, type SignatureFacts } from "@/lib/agreement-signature-state";

export interface AgreementNextStep {
  message: string;
  /** The actions that are refused until this is done. */
  neededFor: string;
}

const STAMP_OR_UPLOAD = "Stamping and uploading the signed copy";

/**
 * What the stamp and signature routes would refuse right now, using their own
 * checks, so the screen can say so before a button is pressed. Sending to the
 * customer has none of these. Nothing is listed once either side has signed.
 */
export async function agreementNextSteps(
  db: SupabaseClient,
  caseId: string,
  agreement: SignatureFacts & { status: string; variables?: unknown },
): Promise<AgreementNextStep[]> {
  if (agreement.status === "executed" || companyStamped(agreement) || customerSigned(agreement)) return [];
  const [papers, unpaid, print, invoice] = await Promise.all([
    pendingBeforeStamp(db, caseId),
    checkVoExecutionPaymentGate(db, caseId),
    agreementPrintGate(db, caseId, agreement),
    agreementInvoiceGate(db, caseId, agreement),
  ]);
  return [
    { message: print, neededFor: "Stamping" },
    { message: invoice, neededFor: STAMP_OR_UPLOAD },
    { message: unpaid, neededFor: STAMP_OR_UPLOAD },
    { message: papers, neededFor: "Stamping with the company seal" },
  ].filter((s): s is AgreementNextStep => !!s.message);
}
