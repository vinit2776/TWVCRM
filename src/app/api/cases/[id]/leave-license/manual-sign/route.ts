import { agreementInvoiceGate } from "@/lib/agreement-signing-gate";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { caseAgreementGateError } from "@/lib/agreement-gate";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { checkVoExecutionPaymentGate } from "@/lib/vo-execution-gate";
import { executeIfBothSigned } from "@/lib/agreement-completion";
import { signedCopyFolder } from "@/lib/agreement-signature-state";
import { isLegacyStampOnlyExecuted } from "@/lib/agreement-signature-state";

/**
 * POST: Record the customer's signed copy of the L&L agreement. The browser puts
 * the PDF straight into storage with a signed URL (a request body is capped at
 * 4.5 MB on Vercel) and sends only its path here.
 *
 * The copy becomes the document of record (signed_document_id); what it replaces
 * stays in the chain through parent_document_id. The agreement executes only if
 * our stamp is already recorded, otherwise it waits for an admin to stamp it.
 * An agreement an earlier version executed on the company stamp alone only
 * receives the copy: its status and the case are left as they are.
 */
const bodySchema = z.object({
  agreement_id: z.string().uuid(),
  filePath: z.string().min(1),
  fileName: z.string().min(1).max(200),
});

const MAX_BYTES = 20 * 1024 * 1024;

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

  const ALLOWED_ROLES = ["admin", "manager", "sales_rep", "office_admin"];
  if (!dbUser || !ALLOWED_ROLES.includes(dbUser.role)) {
    return NextResponse.json({ error: "Not authorized to upload signed documents" }, { status: 403 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "agreement_id, filePath and fileName are required" }, { status: 400 });
  }
  const { agreement_id: agreementId, filePath: storagePath, fileName } = parsed.data;

  // Only a file uploaded for this case may be linked to its agreement.
  if (!storagePath.startsWith(signedCopyFolder(caseId) + "/") || storagePath.includes("..")) {
    return NextResponse.json({ error: "Invalid file path" }, { status: 400 });
  }

  // Verify the agreement exists and belongs to this case
  const { data: agreement } = await supabase
    .from("case_agreements")
    .select("id, status, case_id, stamp_reference, company_stamped_at, customer_signed_at, leegality_status, signed_document_id, generated_document_id, variables")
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

  // sent_to_client belongs here: it is the state an agreement sits in from the
  // moment it goes out until the client responds, which is exactly when a
  // stamp-paper copy comes back signed. Leaving it out made uploading
  // impossible on the mainstream path — and since uploading is what clears the
  // DRAFT watermark, the agreement could never leave draft either.
  const legacyStampOnly = isLegacyStampOnlyExecuted(agreement);
  const allowedStatuses = [
    "draft",
    "internally_approved",
    "sent_to_client",
    "client_approved",
    "signing",
  ];
  if (!legacyStampOnly && !allowedStatuses.includes(agreement.status)) {
    return NextResponse.json(
      { error: `Cannot upload a signed document when agreement is in '${agreement.status}' status` },
      { status: 400 }
    );
  }

  if (!legacyStampOnly) {
    const gateError = await checkVoExecutionPaymentGate(supabase, caseId);
    if (gateError) {
      return NextResponse.json({ error: gateError }, { status: 400 });
    }
    // An executed agreement being re-papered is only warned about, never blocked.
    const invoiceBlock = await agreementInvoiceGate(supabase, caseId, agreement);
    if (invoiceBlock) return NextResponse.json({ error: invoiceBlock }, { status: 409 });
  }

  const adminSupabase = await createAdminClient();
  const { data: blob, error: downloadError } = await adminSupabase.storage
    .from("crm-documents")
    .download(storagePath);
  if (downloadError || !blob) {
    return NextResponse.json({ error: "The uploaded file could not be read. Upload it again." }, { status: 400 });
  }
  const fileBuffer = Buffer.from(await blob.arrayBuffer());
  if (fileBuffer.length > MAX_BYTES) {
    return NextResponse.json({ error: "File must be under 20 MB" }, { status: 400 });
  }
  if (fileBuffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
    return NextResponse.json({ error: "That file is not a PDF" }, { status: 400 });
  }

  // The copy being replaced (a company-stamped one, or the draft) stays in the
  // chain so it can still be opened.
  const previousDocId = agreement.signed_document_id ?? agreement.generated_document_id ?? null;

  // Create a document record for the signed PDF
  const { data: docRecord, error: docError } = await adminSupabase
    .from("documents")
    .insert({
      title: `Leave & License Agreement — Manually Signed`,
      file_name: fileName,
      file_path: storagePath,
      mime_type: "application/pdf",
      size_bytes: fileBuffer.length,
      category: "case_document",
      uploaded_by: dbUser.id,
      ...(previousDocId ? { parent_document_id: previousDocId } : {}),
    })
    .select("id")
    .single();

  // A signed copy that was uploaded but not recorded must not execute the agreement.
  if (docError || !docRecord) {
    return NextResponse.json(
      { error: docError?.message || "Failed to record the signed document" },
      { status: 500 },
    );
  }

  // Update the agreement: the customer's copy is now the document of record.
  const signedAt = new Date().toISOString();
  const { data: updated, error: updateErr } = await supabase
    .from("case_agreements")
    .update({
      signed_document_id: docRecord.id,
      customer_signed_document_id: docRecord.id,
      customer_signed_at: signedAt,
      customer_signed_by_upload: dbUser.id,
    })
    .eq("id", agreementId)
    .eq("case_id", caseId)
    .select("*")
    .single();

  if (updateErr) {
    return NextResponse.json({ error: updateErr.message }, { status: 500 });
  }

  // An agreement an earlier version already executed stays as it is.
  const execution = legacyStampOnly
    ? { outcome: "already_executed" as const }
    : await executeIfBothSigned(supabase, agreementId);
  if (execution.outcome === "failed") {
    return NextResponse.json({ error: execution.detail }, { status: 500 });
  }

  logAudit(supabase, {
    entityType: "case_agreement",
    entityId: agreementId,
    action: "update",
    performedBy: dbUser.id,
    changes: {
      action: { old: null, new: "manual_sign_upload" },
      status: { old: agreement.status, new: execution.outcome === "executed" ? "executed" : agreement.status },
      signed_document: { old: null, new: storagePath },
    },
  });

  return NextResponse.json({ data: updated, execution });
}
