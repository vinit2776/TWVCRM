import { pendingBeforeStamp } from "@/lib/agreement-readiness";
import { renderLeaveLicensePdf } from "@/lib/leave-license-render";
import { agreementPrintGate } from "@/lib/agreement-print-gate";
import { agreementInvoiceGate } from "@/lib/agreement-signing-gate";
import { loadInvoiceFields, missingInvoiceRef, FINAL_COPY_NEEDS_INVOICE } from "@/lib/case-invoice-ref";
import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { generateStampReference } from "@/lib/company-stamp";

const PRE_EXECUTED_STATUSES = [
  "draft",
  "internally_approved",
  "sent_to_client",
  "client_approved",
  "signing",
];

/**
 * POST /api/cases/[id]/leave-license/preview-stamp
 *
 * Admin-only, read-only: renders the same stamped PDF the commit endpoint
 * would produce, without writing to storage or the database, so an admin
 * can review placement before the irreversible stamp-sign-seal action runs.
 * Returns the same stampRef the client must echo back on commit so the
 * saved document is byte-for-byte what was previewed.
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
      { error: "Only admin can preview the sign & seal stamp" },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => null);
  const agreementId = body?.agreement_id as string | undefined;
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

  const printBlock = await agreementPrintGate(supabase, caseId, agreement);
  if (printBlock) return NextResponse.json({ error: printBlock }, { status: 409 });
  const invoiceBlock = await agreementInvoiceGate(supabase, caseId, agreement, { redraws: true });
  if (invoiceBlock) return NextResponse.json({ error: invoiceBlock }, { status: 409 });

  const variables = { ...(agreement.variables as Record<string, unknown>), ...(await loadInvoiceFields(supabase, caseId)) };
  if (missingInvoiceRef(variables)) {
    return NextResponse.json({ error: FINAL_COPY_NEEDS_INVOICE }, { status: 409 });
  }

  const stampRef = generateStampReference();
  const pdfBase64 = (await renderLeaveLicensePdf(await createAdminClient(), variables, { applyCompanyStamp: true, stampRef })).toString("base64");

  return NextResponse.json({ pdfBase64, stampRef });
}
