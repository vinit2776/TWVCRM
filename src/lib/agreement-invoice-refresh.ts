import type { SupabaseClient } from "@supabase/supabase-js";
import { loadInvoiceFields } from "@/lib/case-invoice-ref";
import { writeAgreementPdf } from "@/lib/special-clause/case-regenerate";

/**
 * After a case's invoice is raised, its GST invoice uploaded, or the choice of
 * how to show the fee changed, rewrite the Leave & License drafts to match. Anything either side has
 * signed is left alone. Never throws: invoicing must not fail because of it, and
 * a draft left with the placeholder cannot go out as a final copy.
 */
export async function refreshAgreementInvoiceRef(admin: SupabaseClient, caseId: string): Promise<void> {
  try {
    const { data: agreements } = await admin
      .from("case_agreements")
      .select("id, type, template_key, variables")
      .eq("case_id", caseId)
      .eq("type", "leave_license")
      .in("status", ["draft", "internally_approved", "sent_to_client", "client_approved"])
      .is("stamp_reference", null)
      .is("company_stamped_at", null)
      .is("customer_signed_at", null);
    if (!agreements?.length) return;

    const fields = await loadInvoiceFields(admin, caseId);
    for (const a of agreements as { id: string; type: string; template_key: string; variables: Record<string, unknown> | null }[]) {
      const old = a.variables ?? {};
      const same = (old.agreement_fee_display ?? "amount") === fields.agreement_fee_display
        && (old.invoice_ref_number ?? null) === fields.invoice_ref_number
        && (old.invoice_ref_date ?? null) === fields.invoice_ref_date
        && (old.print_format ?? null) === fields.print_format;
      if (same) continue;
      const variables = { ...old, ...fields };
      const documentId = await writeAgreementPdf(admin, caseId, a, variables);
      const { error } = await admin.from("case_agreements")
        .update({ variables, generated_document_id: documentId })
        .eq("id", a.id);
      if (error) throw new Error(error.message);
    }
  } catch (err) {
    console.error(`[agreement-invoice-ref] case ${caseId}:`, err instanceof Error ? err.message : err);
  }
}
