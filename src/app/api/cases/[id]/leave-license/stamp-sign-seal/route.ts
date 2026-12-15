import { sendAgreementToCustomer } from "@/lib/agreement-send";
import { pendingBeforeStamp } from "@/lib/agreement-readiness";
import { renderLeaveLicensePdf } from "@/lib/leave-license-render";
import { agreementPrintGate } from "@/lib/agreement-print-gate";
import { agreementInvoiceGate } from "@/lib/agreement-signing-gate";
import { loadInvoiceFields, missingInvoiceRef, FINAL_COPY_NEEDS_INVOICE } from "@/lib/case-invoice-ref";
import { NextRequest, NextResponse } from "next/server";
import { caseAgreementGateError } from "@/lib/agreement-gate";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { generateStampReference } from "@/lib/company-stamp";
import { checkVoExecutionPaymentGate } from "@/lib/vo-execution-gate";

const PRE_EXECUTED_STATUSES = [
  "draft",
  "internally_approved",
  "sent_to_client",
  "client_approved",
  "signing",
];

/**
 * POST /api/cases/[id]/leave-license/stamp-sign-seal
 *
 * Admin-only manual/offline alternative to Leegality: regenerates the
 * Leave & License agreement PDF from its stored variables with TWV's
 * signature and seal embedded in the Lessor signature cell. Records that the
 * company has stamped; it does NOT execute the agreement or advance the case,
 * because the customer has not signed yet. The agreement executes when the
 * customer's signed copy is uploaded (manual-sign). Does not touch the
 * Leegality e-sign flow.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: caseId } = await params;
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: dbUser } = await supabase
    .from("users")
    .select("id, role")
    .eq("auth_id", user.id)
    .single();

  if (!dbUser || dbUser.role !== "admin") {
    return NextResponse.json(
      { error: "Only admin can stamp the sign & seal" },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => null);
  const agreementId = body?.agreement_id as string | undefined;
  const previewedStampRef = body?.stampRef as string | undefined;
  if (!agreementId) {
    return NextResponse.json({ error: "agreement_id is required" }, { status: 400 });
  }

  const { data: agreement } = await supabase
    .from("case_agreements")
    .select("id, status, signed_document_id, variables, stamp_reference, company_stamped_at, customer_signed_at, leegality_status")
    .eq("id", agreementId)
    .eq("case_id", caseId)
    .eq("type", "leave_license")
    .single();

  if (!agreement) {
    return NextResponse.json({ error: "L&L Agreement not found" }, { status: 404 });
  }

  {
    const clauseBlock = await caseAgreementGateError(supabase, caseId, agreementId);
    if (clauseBlock) return NextResponse.json({ error: clauseBlock }, { status: 409 });
  }

  if (agreement.company_stamped_at) {
    return NextResponse.json(
      { error: "Our stamp is already recorded for this agreement." },
      { status: 400 }
    );
  }

  if (agreement.signed_document_id) {
    return NextResponse.json(
      { error: "This agreement already has a signed document." },
      { status: 400 }
    );
  }

  if (!PRE_EXECUTED_STATUSES.includes(agreement.status)) {
    return NextResponse.json(
      { error: `Cannot stamp an agreement in '${agreement.status}' status` },
      { status: 400 }
    );
  }

  const pending = await pendingBeforeStamp(supabase, caseId);
  if (pending) return NextResponse.json({ error: pending }, { status: 409 });

  const gateError = await checkVoExecutionPaymentGate(supabase, caseId);
  if (gateError) {
    return NextResponse.json({ error: gateError }, { status: 400 });
  }

  const printBlock = await agreementPrintGate(supabase, caseId, agreement);
  if (printBlock) return NextResponse.json({ error: printBlock }, { status: 409 });
  const invoiceBlock = await agreementInvoiceGate(supabase, caseId, agreement, { redraws: true });
  if (invoiceBlock) return NextResponse.json({ error: invoiceBlock }, { status: 409 });

  const variables = { ...(agreement.variables as Record<string, unknown>), ...(await loadInvoiceFields(supabase, caseId)) };
  if (missingInvoiceRef(variables)) {
    return NextResponse.json({ error: FINAL_COPY_NEEDS_INVOICE }, { status: 409 });
  }

  const stampRef = previewedStampRef || generateStampReference();
  const adminSupabase = await createAdminClient();
  const stampedBuffer = await renderLeaveLicensePdf(adminSupabase, variables, { applyCompanyStamp: true, stampRef });
  const storagePath = `case-agreements/${caseId}/stamped-sign-seal-${Date.now()}.pdf`;

  const { error: uploadError } = await adminSupabase.storage
    .from("crm-documents")
    .upload(storagePath, stampedBuffer, {
      contentType: "application/pdf",
      upsert: false,
    });

  if (uploadError) {
    return NextResponse.json(
      { error: "Storage upload failed: " + uploadError.message },
      { status: 500 }
    );
  }

  const { data: docRecord, error: docError } = await adminSupabase
    .from("documents")
    .insert({
      title: `Leave & License Agreement — Stamped (${stampRef})`,
      file_name: "leave-license-stamped.pdf",
      file_path: storagePath,
      mime_type: "application/pdf",
      size_bytes: stampedBuffer.length,
      category: "case_document",
      uploaded_by: dbUser.id,
    })
    .select("id")
    .single();

  if (docError || !docRecord) {
    return NextResponse.json(
      { error: docError?.message || "Failed to create document record" },
      { status: 500 }
    );
  }

  const { data: updated, error: updateErr } = await supabase
    .from("case_agreements")
    .update({
      signed_document_id: docRecord.id,
      variables,
      stamp_reference: stampRef,
      pre_stamp_status: agreement.status,
      company_stamped_at: new Date().toISOString(),
      company_stamped_by: dbUser.id,
    })
    .eq("id", agreementId)
    .eq("case_id", caseId)
    .select("*")
    .single();

  if (updateErr) {
    return NextResponse.json({ error: updateErr.message }, { status: 500 });
  }

  logAudit(supabase, {
    entityType: "case_agreement",
    entityId: agreementId,
    action: "update",
    performedBy: dbUser.id,
    changes: {
      action: { old: null, new: "sign_seal_stamp" },
      stamp_reference: { old: null, new: stampRef },
      signed_document_id: { old: null, new: docRecord.id },
    },
  });

  // The stamp is saved either way; a failed email leaves it "stamped, not sent" to be retried.
  let send: { ok: boolean; to?: string; error?: string } | null = null;
  if (body?.send === true) {
    const result = await sendAgreementToCustomer(supabase, { caseId, performedBy: dbUser.id, cc: [], requestedClean: true })
      .catch((err: unknown) => ({ ok: false as const, status: 500, error: err instanceof Error ? err.message : "Send failed" }));
    send = result.ok ? { ok: true, to: result.data.to } : { ok: false, error: result.error };
  }

  return NextResponse.json({ data: { ...updated, stamp_reference: stampRef }, send });
}
