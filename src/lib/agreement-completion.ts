import type { SupabaseClient } from "@supabase/supabase-js";
import { downloadStampedDocument } from "@/lib/leegality";
import { checkVoExecutionPaymentGate } from "@/lib/vo-execution-gate";
import { advanceCaseOnAgreementExecuted } from "@/lib/case-status-events";
import { companyStamped, customerSigned } from "@/lib/agreement-signature-state";

/**
 * Completion of a case agreement signed through Leegality, shared by the
 * webhook and the "check status" action so both leave the same record behind.
 * The only other way to execute a Leave & License agreement is uploading the
 * customer's signed copy (leave-license/manual-sign).
 */

/** Fetch the signed PDF from Leegality and store it in crm-documents. */
export async function storeSignedDocument(
  admin: SupabaseClient,
  params: { documentId: string; title: string; storagePathPrefix: string; parentDocumentId?: string | null },
): Promise<{ documentRecordId: string | null; error: string | null }> {
  try {
    const { pdfBase64, fileName } = await downloadStampedDocument(params.documentId);
    if (!pdfBase64) {
      return { documentRecordId: null, error: "Leegality returned an empty document" };
    }

    const fileBuffer = Buffer.from(pdfBase64, "base64");
    const storagePath = `${params.storagePathPrefix}/leegality-signed-${Date.now()}.pdf`;

    const { error: uploadError } = await admin.storage
      .from("crm-documents")
      .upload(storagePath, fileBuffer, { contentType: "application/pdf", upsert: false });
    if (uploadError) {
      return { documentRecordId: null, error: `Storage upload failed: ${uploadError.message}` };
    }

    const { data: docRecord, error: insertError } = await admin
      .from("documents")
      .insert({
        title: params.title,
        file_name: fileName,
        file_path: storagePath,
        mime_type: "application/pdf",
        size_bytes: fileBuffer.length,
        category: "contract_document",
        ...(params.parentDocumentId ? { parent_document_id: params.parentDocumentId } : {}),
      })
      .select("id")
      .single();
    if (insertError) {
      return { documentRecordId: null, error: `documents insert failed: ${insertError.message}` };
    }

    return { documentRecordId: docRecord.id, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { documentRecordId: null, error: `Document fetch failed: ${message}` };
  }
}

export type CompletionOutcome =
  | "executed"
  | "already_executed"
  | "held_unpaid"
  | "no_document"
  | "failed";

export interface CompletionResult {
  outcome: CompletionOutcome;
  /** Plain-language reason, for the webhook log and the user. */
  detail?: string;
}

/**
 * Record that Leegality reports every signature collected, then execute the
 * agreement if the signed PDF is on file and the case is paid. Safe to call
 * again: a replay stores no second copy.
 */
export async function completeESignedAgreement(
  admin: SupabaseClient,
  agreementId: string,
): Promise<CompletionResult> {
  const { data: a, error: readError } = await admin
    .from("case_agreements")
    .select("id, case_id, type, status, leegality_document_id, leegality_status, signed_document_id, generated_document_id, company_stamped_at, customer_signed_at, customer_signed_document_id")
    .eq("id", agreementId)
    .maybeSingle();
  if (readError || !a) return { outcome: "failed", detail: readError?.message || "Agreement not found" };

  if (a.status === "executed" && (a.customer_signed_document_id || a.leegality_status === "COMPLETED")) {
    return { outcome: "already_executed" };
  }

  const isLeaveLicense = a.type === "leave_license";
  const now = new Date().toISOString();

  // A run that was held for payment has already stored the copy.
  let documentId: string | null = a.customer_signed_document_id ?? null;
  if (!documentId) {
    const stored = await storeSignedDocument(admin, {
      documentId: a.leegality_document_id,
      title: `${isLeaveLicense ? "Leave & License Agreement" : "Agreement"} — Signed via Leegality`,
      storagePathPrefix: `case-agreements/${a.case_id}`,
      parentDocumentId: a.signed_document_id ?? a.generated_document_id ?? null,
    });
    if (!stored.documentRecordId) {
      // Signed at Leegality, but we hold no copy: record the fact and stop.
      await admin.from("case_agreements").update({ leegality_status: "COMPLETED" }).eq("id", a.id);
      return { outcome: "no_document", detail: stored.error ?? "The signed copy could not be fetched" };
    }
    documentId = stored.documentRecordId;
  }

  const signatures = {
    leegality_status: "COMPLETED",
    signed_document_id: documentId,
    customer_signed_document_id: documentId,
    customer_signed_at: a.customer_signed_at ?? now,
    // The company signs in the same Leegality request.
    company_stamped_at: a.company_stamped_at ?? now,
  };

  const unpaid = isLeaveLicense ? await checkVoExecutionPaymentGate(admin, a.case_id) : null;

  const { error: updateError } = await admin
    .from("case_agreements")
    .update({ ...signatures, ...(unpaid ? {} : { status: "executed", signed_at: now }) })
    .eq("id", a.id);
  if (updateError) return { outcome: "failed", detail: updateError.message };

  if (unpaid) return { outcome: "held_unpaid", detail: unpaid };

  if (isLeaveLicense) {
    await admin.from("cases").update({ ll_agreement_status: "executed" }).eq("id", a.case_id);
    await advanceCaseOnAgreementExecuted(admin, a.case_id);
  }
  return { outcome: "executed" };
}

export type ExecuteOutcome =
  | "executed"
  | "already_executed"
  | "awaiting_company"
  | "awaiting_customer"
  | "held_unpaid"
  | "failed";

/**
 * Execute a paper-signed Leave & License once both signatures are recorded.
 * Called after whichever of the two arrives second.
 */
export async function executeIfBothSigned(
  db: SupabaseClient,
  agreementId: string,
): Promise<{ outcome: ExecuteOutcome; detail?: string }> {
  const { data: a, error } = await db
    .from("case_agreements")
    .select("id, case_id, status, stamp_reference, company_stamped_at, customer_signed_at, leegality_status")
    .eq("id", agreementId)
    .maybeSingle();
  if (error || !a) return { outcome: "failed", detail: error?.message || "Agreement not found" };

  if (a.status === "executed") return { outcome: "already_executed" };
  if (!companyStamped(a)) return { outcome: "awaiting_company" };
  if (!customerSigned(a)) return { outcome: "awaiting_customer" };

  const unpaid = await checkVoExecutionPaymentGate(db, a.case_id);
  if (unpaid) return { outcome: "held_unpaid", detail: unpaid };

  const { error: updateError } = await db
    .from("case_agreements")
    .update({ status: "executed", signed_at: new Date().toISOString() })
    .eq("id", a.id);
  if (updateError) return { outcome: "failed", detail: updateError.message };

  await db.from("cases").update({ ll_agreement_status: "executed" }).eq("id", a.case_id);
  await advanceCaseOnAgreementExecuted(db, a.case_id);
  return { outcome: "executed" };
}

/**
 * An agreement both sides signed but that was held for payment is executed once
 * the money arrives, without anyone having to come back to it.
 */
export async function resumeHeldSigning(db: SupabaseClient, caseId: string): Promise<void> {
  try {
    const { data: a } = await db
      .from("case_agreements")
      .select("id, status, stamp_reference, company_stamped_at, customer_signed_at, leegality_status")
      .eq("case_id", caseId)
      .eq("type", "leave_license")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!a || a.status === "executed") return;
    if (a.leegality_status === "COMPLETED") await completeESignedAgreement(db, a.id);
    else if (companyStamped(a) && customerSigned(a)) await executeIfBothSigned(db, a.id);
  } catch (err) {
    console.error(`[agreement-completion] resume for case ${caseId}:`, err instanceof Error ? err.message : err);
  }
}
