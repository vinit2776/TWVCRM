import type { SupabaseClient } from "@supabase/supabase-js";
import { checkAgreementDates } from "@/lib/agreement-dates";
import { ESTAMP_MISSING, hasEstampCertificate } from "@/lib/estamp-certificate";
import { companyStamped, customerSigned, type SignatureFacts } from "@/lib/agreement-signature-state";

/**
 * The reason a signing copy can't be produced yet, or null. Skipped once either
 * side has signed: the paper is fixed by then.
 */
export async function agreementPrintGate(
  db: SupabaseClient,
  caseId: string,
  agreement: SignatureFacts & { variables?: unknown },
): Promise<string | null> {
  if (companyStamped(agreement) || customerSigned(agreement)) return null;
  const { data, error } = await db.from("cases").select("agreement_print_format, start_date").eq("id", caseId).maybeSingle();
  if (error) throw new Error(`Could not read the case: ${error.message}`);
  const v = (agreement.variables ?? {}) as { stamp_issue_date?: string; execution_date?: string };
  const dates = checkAgreementDates({
    format: data?.agreement_print_format,
    stampIssueDate: v.stamp_issue_date,
    executionDate: v.execution_date,
    startDate: data?.start_date,
  }).error;
  if (dates) return dates;
  return data?.agreement_print_format === "estamp" && !hasEstampCertificate(agreement.variables) ? ESTAMP_MISSING : null;
}
