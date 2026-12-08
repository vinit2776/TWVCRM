import { agreementPrintGate } from "@/lib/agreement-print-gate";
import { agreementInvoiceGate } from "@/lib/agreement-signing-gate";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { caseAgreementGateError } from "@/lib/agreement-gate";
import { checkVoExecutionPaymentGate } from "@/lib/vo-execution-gate";
import { executeIfBothSigned } from "@/lib/agreement-completion";
import { companyStamped } from "@/lib/agreement-signature-state";

const bodySchema = z.object({ agreement_id: z.string().uuid() });

/**
 * POST /api/cases/[id]/leave-license/record-hand-stamp
 *
 * Admin-only: records that TWV signed and sealed the paper copy by hand (stamp
 * paper), without drawing anything on a PDF. If the customer's copy is already
 * on file, this executes the agreement.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: caseId } = await params;
  const supabase = await createClient();

  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || dbUser.role !== "admin") {
    return NextResponse.json({ error: "Only admin can record the company stamp" }, { status: 403 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "agreement_id is required" }, { status: 400 });
  const agreementId = parsed.data.agreement_id;

  const { data: agreement } = await supabase
    .from("case_agreements")
    .select("id, status, stamp_reference, company_stamped_at, customer_signed_at, leegality_status, leegality_document_id, variables")
    .eq("id", agreementId)
    .eq("case_id", caseId)
    .eq("type", "leave_license")
    .single();
  if (!agreement) return NextResponse.json({ error: "L&L Agreement not found" }, { status: 404 });

  if (companyStamped(agreement)) {
    return NextResponse.json({ error: "Our stamp is already recorded for this agreement." }, { status: 400 });
  }
  // With e-signing, the company signs in the same Leegality request.
  if (agreement.leegality_status === "COMPLETED" || (agreement.status === "signing" && agreement.leegality_document_id)) {
    return NextResponse.json({ error: "This agreement is being e-signed, so a hand stamp doesn't apply." }, { status: 400 });
  }

  const clauseBlock = await caseAgreementGateError(supabase, caseId, agreementId);
  if (clauseBlock) return NextResponse.json({ error: clauseBlock }, { status: 409 });

  // Same payment rule as stamping in the app. An executed agreement is only being completed on record.
  if (agreement.status !== "executed") {
    const unpaid = await checkVoExecutionPaymentGate(supabase, caseId);
    if (unpaid) return NextResponse.json({ error: unpaid }, { status: 400 });
    const printBlock = await agreementPrintGate(supabase, caseId, agreement);
    if (printBlock) return NextResponse.json({ error: printBlock }, { status: 409 });
    const invoiceBlock = await agreementInvoiceGate(supabase, caseId, agreement);
    if (invoiceBlock) return NextResponse.json({ error: invoiceBlock }, { status: 409 });
  }

  const { data: updated, error: updateError } = await supabase
    .from("case_agreements")
    .update({ company_stamped_at: new Date().toISOString(), company_stamped_by: dbUser.id })
    .eq("id", agreementId)
    .eq("case_id", caseId)
    .select("*")
    .single();
  if (updateError) return NextResponse.json({ error: updateError.message }, { status: 500 });

  const execution = await executeIfBothSigned(supabase, agreementId);

  logAudit(supabase, {
    entityType: "case_agreement",
    entityId: agreementId,
    action: "update",
    performedBy: dbUser.id,
    changes: {
      action: { old: null, new: "company_stamp_recorded_by_hand" },
      status: { old: agreement.status, new: execution.outcome === "executed" ? "executed" : agreement.status },
    },
  });

  if (execution.outcome === "failed") return NextResponse.json({ error: execution.detail }, { status: 500 });
  return NextResponse.json({ data: updated, execution });
}
