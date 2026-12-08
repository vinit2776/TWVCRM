import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { PRINT_FORMATS, applyExecutionDate, caseEndAfterStartChange, checkAgreementDates, needsStampDate, todayInIndia } from "@/lib/agreement-dates";
import { termVariables } from "@/lib/leave-license-generator";
import { companyStamped, customerSigned } from "@/lib/agreement-signature-state";
import { writeAgreementPdf } from "@/lib/special-clause/case-regenerate";
import { DEFAULT_STAMP_START_MM, MAX_STAMP_START_MM, MIN_STAMP_START_MM, STAMP_PAPER_SIZES } from "@/lib/stamp-paper";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date");
const bodySchema = z.object({
  agreement_id: z.string().uuid(),
  print_format: z.enum(PRINT_FORMATS),
  stamp_issue_date: isoDate.optional().or(z.literal("")),
  execution_date: isoDate.optional().or(z.literal("")),
  valid_from: isoDate.optional(),
  stamp_paper_size: z.enum(STAMP_PAPER_SIZES).optional(),
  stamp_start_mm: z.number().min(MIN_STAMP_START_MM, "Start position is too high").max(MAX_STAMP_START_MM, "Start position is too low").optional(),
});

const ALLOWED_ROLES = ["admin", "manager", "sales_rep", "office_admin", "coordinator"];

/**
 * POST /api/cases/[id]/leave-license/print-settings
 *
 * How the agreement is printed, and its stamp, execution and valid-from dates.
 * Separate from editing the wording because stamp paper is often bought after the
 * agreement has gone to the customer. Redraws the PDF; the status is left as it
 * is. A new valid-from date also moves the case's term, so regenerating keeps it.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: caseId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !ALLOWED_ROLES.includes(dbUser.role)) {
    return NextResponse.json({ error: "Not authorized to set agreement dates" }, { status: 403 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid request" }, { status: 400 });
  }
  const { agreement_id: agreementId, print_format: format } = parsed.data;

  // Service client after the role check: coordinators set dates but have no write policy on these tables.
  const admin = await createAdminClient();
  const { data: agreement } = await admin
    .from("case_agreements")
    .select("id, type, template_key, status, variables, stamp_reference, company_stamped_at, customer_signed_at, leegality_status, leegality_document_id")
    .eq("id", agreementId)
    .eq("case_id", caseId)
    .eq("type", "leave_license")
    .single();
  if (!agreement) return NextResponse.json({ error: "L&L Agreement not found" }, { status: 404 });

  if (agreement.status === "executed" || companyStamped(agreement) || customerSigned(agreement)) {
    return NextResponse.json({ error: "This agreement has been signed, so its printing and dates are fixed." }, { status: 409 });
  }
  if (agreement.status === "signing" && agreement.leegality_document_id) {
    return NextResponse.json({ error: "This agreement is out for e-signing, so its dates can't be changed." }, { status: 409 });
  }

  const { data: kase, error: readError } = await admin
    .from("cases")
    .select("start_date, end_date, tenure_months, tenure_extra_days")
    .eq("id", caseId)
    .single();
  if (readError || !kase) return NextResponse.json({ error: readError?.message || "Case not found" }, { status: 500 });
  const saved = agreement.variables as { start_date?: string; tenure_months?: number };
  const validFrom = parsed.data.valid_from;
  const stampIssueDate = needsStampDate(format) ? parsed.data.stamp_issue_date || null : null;
  const executionDate = parsed.data.execution_date || (needsStampDate(format) ? null : todayInIndia());
  const { error: dateError, warning } = checkAgreementDates({
    format, stampIssueDate, executionDate, startDate: validFrom ?? saved.start_date,
  });
  if (dateError) return NextResponse.json({ error: dateError }, { status: 400 });

  const variables: Record<string, unknown> = {
    ...(agreement.variables as Record<string, unknown>),
    ...(validFrom ? termVariables(validFrom, saved.tenure_months || kase.tenure_months || 12) : {}),
    stamp_issue_date: stampIssueDate,
    execution_date: executionDate,
    print_format: format,
    ...(format === "stamp"
      ? {
          stamp_paper_size: parsed.data.stamp_paper_size ?? "a4",
          stamp_start_mm: parsed.data.stamp_start_mm ?? DEFAULT_STAMP_START_MM,
        }
      : {}),
  };
  applyExecutionDate(variables);

  const { error: caseError } = await admin.from("cases").update({ agreement_print_format: format }).eq("id", caseId);
  if (caseError) return NextResponse.json({ error: caseError.message }, { status: 500 });

  try {
    const documentId = await writeAgreementPdf(admin, caseId, agreement, variables);
    const { error } = await admin.from("case_agreements")
      .update({ variables, generated_document_id: documentId, ...(validFrom ? { valid_from: validFrom } : {}) })
      .eq("id", agreementId);
    if (error) throw new Error(error.message);
    if (validFrom) {
      const { error: termError } = await admin.from("cases")
        .update({ start_date: validFrom, end_date: caseEndAfterStartChange(kase, validFrom) })
        .eq("id", caseId);
      if (termError) throw new Error(termError.message);
    }
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not redraw the agreement" }, { status: 500 });
  }

  logAudit(supabase, {
    entityType: "case_agreement",
    entityId: agreementId,
    action: "update",
    performedBy: dbUser.id,
    changes: {
      action: { old: null, new: "print_settings" },
      print_format: { old: null, new: format },
      stamp_issue_date: { old: null, new: stampIssueDate },
      execution_date: { old: null, new: executionDate },
      ...(validFrom ? { valid_from: { old: kase.start_date, new: validFrom } } : {}),
    },
  });

  return NextResponse.json({ ok: true, warning });
}
