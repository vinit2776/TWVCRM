import { agreementPrintGate } from "@/lib/agreement-print-gate";
import { agreementInvoiceGate } from "@/lib/agreement-signing-gate";
import { missingInvoiceRef, FINAL_COPY_NEEDS_INVOICE } from "@/lib/case-invoice-ref";
import { NextRequest, NextResponse } from "next/server";
import { caseAgreementGateError } from "@/lib/agreement-gate";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import {
  uploadForEStampAndSigning,
  getSigningStatus,
  isLeegalitySigningEnabled,
} from "@/lib/leegality";
import { checkVoExecutionPaymentGate } from "@/lib/vo-execution-gate";
import { completeESignedAgreement } from "@/lib/agreement-completion";

/**
 * POST: Leegality e-stamp & e-sign operations (user-triggered)
 *   action: 'initiate' — Upload PDF to Leegality for e-stamping + signing
 *   action: 'check_status' — Poll Leegality for current status
 *
 * Leegality webhook callbacks are handled by /api/webhooks/leegality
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

  const body = await request.json();
  const action = body.action as string;
  const agreementId = body.agreement_id as string;

  if (!agreementId) {
    return NextResponse.json({ error: "agreement_id is required" }, { status: 400 });
  }

  const { data: dbUser } = await supabase
    .from("users")
    .select("id, role")
    .eq("auth_id", user.id)
    .single();

  // The same roles that may upload a signed copy.
  const ALLOWED_ROLES = ["admin", "manager", "sales_rep", "office_admin"];
  if (!dbUser || !ALLOWED_ROLES.includes(dbUser.role)) {
    return NextResponse.json({ error: "Not authorized to manage e-signing" }, { status: 403 });
  }

  const adminSupabase = await createAdminClient();

  // Fetch the agreement
  const { data: agreement } = await supabase
    .from("case_agreements")
    .select("*, generated_document:documents!case_agreements_generated_document_id_fkey(file_path, file_name)")
    .eq("id", agreementId)
    .eq("case_id", caseId)
    .eq("type", "leave_license")
    .single();

  if (!agreement) {
    return NextResponse.json({ error: "L&L Agreement not found" }, { status: 404 });
  }

  switch (action) {
    case "initiate": {
      if (!["client_approved"].includes(agreement.status)) {
        return NextResponse.json(
          { error: "Agreement must be client approved before initiating e-signing" },
          { status: 400 }
        );
      }

      // Only starting is gated on the clause and address rules: a status check
      // records a signature that has already happened, as the webhook does.
      const clauseBlock = await caseAgreementGateError(supabase, caseId, agreementId);
      if (clauseBlock) return NextResponse.json({ error: clauseBlock }, { status: 409 });

      // Signing cannot start until the case invoice is paid — same rule as
      // execution, checked before any Leegality call creates a signing link.
      const unpaidMessage = await checkVoExecutionPaymentGate(supabase, caseId);
      if (unpaidMessage) {
        return NextResponse.json({ error: unpaidMessage }, { status: 403 });
      }

      const printBlock = await agreementPrintGate(supabase, caseId, agreement);
      if (printBlock) return NextResponse.json({ error: printBlock }, { status: 409 });
      const invoiceBlock = await agreementInvoiceGate(supabase, caseId, agreement);
      if (invoiceBlock) return NextResponse.json({ error: invoiceBlock }, { status: 409 });

      if (missingInvoiceRef(agreement.variables)) {
        return NextResponse.json({ error: `${FINAL_COPY_NEEDS_INVOICE} Then regenerate the agreement.` }, { status: 409 });
      }

      if (!(await isLeegalitySigningEnabled(adminSupabase))) {
        return NextResponse.json(
          { error: "E-signing via Leegality is currently turned off. Use company stamp or upload a manually signed document instead." },
          { status: 400 }
        );
      }

      // Download the PDF from storage
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const docRaw = agreement.generated_document as any;
      const doc = Array.isArray(docRaw) ? docRaw[0] : docRaw;

      if (!doc?.file_path) {
        return NextResponse.json({ error: "No PDF document found" }, { status: 400 });
      }

      const { data: pdfData, error: dlError } = await adminSupabase.storage
        .from("crm-documents")
        .download(doc.file_path);

      if (dlError || !pdfData) {
        return NextResponse.json({ error: "Failed to download PDF" }, { status: 500 });
      }

      const pdfBuffer = Buffer.from(await pdfData.arrayBuffer());
      const vars = (agreement.variables || {}) as Record<string, string>;

      // Upload to Leegality
      let result;
      try {
        result = await uploadForEStampAndSigning({
          pdfBuffer,
          documentName: `Leave & License - ${vars.client_name || "Client"}`,
          lessorSigner: {
            name: "Naval Chordia",
            email: "naval@theworkvilla.com",
            phone: "+919791097900",
          },
          lesseeSigner: {
            name: vars.lessee_signatory_name || vars.client_name || "Client",
            email: vars.client_email || "",
            phone: vars.client_phone || "",
            signMethod: "aadhaar_esign",
          },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[ll-sign] Leegality upload error:", message);
        return NextResponse.json(
          { error: `Leegality error: ${message}` },
          { status: 502 }
        );
      }

      // Update agreement with Leegality details
      await supabase
        .from("case_agreements")
        .update({
          status: "signing",
          leegality_document_id: result.documentId,
          leegality_sign_url: result.signUrl,
          leegality_status: result.status,
          leegality_estamp_value: result.stampDutyPaid,
        })
        .eq("id", agreementId);

      // Update case status
      await supabase
        .from("cases")
        .update({ ll_agreement_status: "signing" })
        .eq("id", caseId);

      if (dbUser?.id) {
        logAudit(supabase, {
          entityType: "case_agreement",
          entityId: agreementId,
          action: "update",
          performedBy: dbUser.id,
          changes: {
            action: { old: null, new: "initiate_leegality_signing" },
            leegality_document_id: { old: null, new: result.documentId },
          },
        });
      }

      return NextResponse.json({
        data: {
          documentId: result.documentId,
          signUrl: result.signUrl,
          status: result.status,
          stampDutyPaid: result.stampDutyPaid,
        },
      });
    }

    case "check_status": {
      const docId = agreement.leegality_document_id as string;
      if (!docId) {
        return NextResponse.json({ error: "No Leegality document ID found" }, { status: 400 });
      }

      let status;
      try {
        status = await getSigningStatus(docId);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return NextResponse.json({ error: `Leegality error: ${message}` }, { status: 502 });
      }

      // Completion is shared with the webhook: it stores the signed copy and
      // executes only if the case is paid. Pressing this again after payment
      // is how a held agreement is completed.
      if (status.status === "COMPLETED") {
        const completion = await completeESignedAgreement(adminSupabase, agreementId);
        if (completion.outcome === "failed") {
          return NextResponse.json({ error: completion.detail }, { status: 500 });
        }
        if (dbUser?.id && completion.outcome === "executed") {
          logAudit(supabase, {
            entityType: "case_agreement",
            entityId: agreementId,
            action: "update",
            performedBy: dbUser.id,
            changes: {
              action: { old: null, new: "complete_leegality_signing" },
              status: { old: agreement.status, new: "executed" },
            },
          });
        }
        return NextResponse.json({ data: status, completion });
      }

      await supabase
        .from("case_agreements")
        .update({ leegality_status: status.status })
        .eq("id", agreementId);

      return NextResponse.json({ data: status });
    }

    default:
      return NextResponse.json(
        { error: "Invalid action. Valid: initiate, check_status" },
        { status: 400 }
      );
  }
}
