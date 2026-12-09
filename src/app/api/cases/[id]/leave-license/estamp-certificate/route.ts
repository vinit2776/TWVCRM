import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { companyStamped, customerSigned } from "@/lib/agreement-signature-state";
import {
  ESTAMP_MAX_BYTES, certificateKind, estampUploadFolder, prependCertificate,
} from "@/lib/estamp-certificate";
import { writeAgreementPdf } from "@/lib/special-clause/case-regenerate";
import { loadInvoiceFields } from "@/lib/case-invoice-ref";

const bodySchema = z.object({
  agreement_id: z.string().uuid(),
  certificate_number: z.string().trim().min(1, "Enter the certificate number").max(80),
  // Absent when only the number is being corrected.
  filePath: z.string().min(1).optional(),
  fileName: z.string().min(1).max(200).optional(),
});

const ALLOWED_ROLES = ["admin", "manager", "sales_rep", "office_admin", "coordinator"];

/**
 * POST /api/cases/[id]/leave-license/estamp-certificate
 *
 * Records an e-stamp certificate bought outside the CRM (uploaded straight to
 * storage) and redraws the agreement with it in front.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: caseId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !ALLOWED_ROLES.includes(dbUser.role)) {
    return NextResponse.json({ error: "Not authorized to upload e-stamp certificates" }, { status: 403 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid request" }, { status: 400 });
  }
  const { agreement_id: agreementId, certificate_number: number, filePath, fileName } = parsed.data;

  const admin = await createAdminClient();
  const { data: agreement } = await admin
    .from("case_agreements")
    .select("id, type, template_key, status, variables, stamp_reference, company_stamped_at, customer_signed_at, leegality_status, leegality_document_id")
    .eq("id", agreementId)
    .eq("case_id", caseId)
    .eq("type", "leave_license")
    .single();
  if (!agreement) return NextResponse.json({ error: "L&L Agreement not found" }, { status: 404 });

  if (agreement.status === "executed" || companyStamped(agreement) || customerSigned(agreement)
      || (agreement.status === "signing" && agreement.leegality_document_id)) {
    return NextResponse.json({ error: "This agreement has been signed or sent for signing, so its e-stamp is fixed." }, { status: 409 });
  }

  const fields = await loadInvoiceFields(admin, caseId);
  if (fields.print_format !== "estamp") {
    return NextResponse.json({ error: "Choose E-stamp under Printing and dates, and save, before uploading a certificate." }, { status: 400 });
  }

  const old = (agreement.variables ?? {}) as Record<string, unknown>;
  let documentId = (old.estamp_certificate_document_id as string | undefined) ?? null;

  if (filePath) {
    if (!filePath.startsWith(estampUploadFolder(caseId) + "/") || filePath.includes("..")) {
      return NextResponse.json({ error: "Invalid file path" }, { status: 400 });
    }
    const { data: blob, error: downloadError } = await admin.storage.from("crm-documents").download(filePath);
    if (downloadError || !blob) {
      return NextResponse.json({ error: "The uploaded file could not be read. Upload it again." }, { status: 400 });
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length > ESTAMP_MAX_BYTES) return NextResponse.json({ error: "File must be under 10 MB" }, { status: 400 });
    const kind = certificateKind(bytes);
    if (!kind) return NextResponse.json({ error: "Upload a PDF, PNG or JPG file" }, { status: 400 });
    // Fail now, not at stamping, if the file can't be placed in front of a PDF (damaged or password-protected).
    try {
      const { PDFDocument } = await import("pdf-lib");
      const blank = await PDFDocument.create();
      blank.addPage();
      await prependCertificate(await blank.save(), bytes);
    } catch {
      return NextResponse.json({ error: "That file is damaged or password-protected. Upload an unlocked copy." }, { status: 400 });
    }

    const { data: record, error: insertError } = await admin
      .from("documents")
      .insert({
        title: `E-stamp certificate ${number}`,
        file_name: fileName ?? `estamp-certificate.${kind}`,
        file_path: filePath,
        mime_type: kind === "pdf" ? "application/pdf" : kind === "png" ? "image/png" : "image/jpeg",
        size_bytes: bytes.length,
        category: "case_document",
        uploaded_by: dbUser.id,
        ...(documentId ? { parent_document_id: documentId } : {}),
      })
      .select("id")
      .single();
    if (insertError || !record) {
      return NextResponse.json({ error: insertError?.message || "Failed to record the certificate" }, { status: 500 });
    }
    documentId = record.id;
  }

  if (!documentId) return NextResponse.json({ error: "Choose the certificate file" }, { status: 400 });

  const variables = { ...old, ...fields, estamp_certificate_document_id: documentId, estamp_certificate_number: number };
  try {
    const generatedId = await writeAgreementPdf(admin, caseId, agreement, variables);
    const { error } = await admin.from("case_agreements")
      .update({ variables, generated_document_id: generatedId })
      .eq("id", agreementId);
    if (error) throw new Error(error.message);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not add the certificate to the agreement" }, { status: 500 });
  }

  logAudit(supabase, {
    entityType: "case_agreement",
    entityId: agreementId,
    action: "update",
    performedBy: dbUser.id,
    changes: {
      action: { old: null, new: "estamp_certificate" },
      certificate_number: { old: old.estamp_certificate_number ?? null, new: number },
      certificate_document: { old: old.estamp_certificate_document_id ?? null, new: documentId },
    },
  });

  return NextResponse.json({ ok: true });
}
