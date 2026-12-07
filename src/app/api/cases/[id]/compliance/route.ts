import { activateCaseIfReady } from "@/lib/case-auto-activation";
import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { updateComplianceCheckSchema } from "@/lib/validations";
import { logAudit } from "@/lib/audit";
import { approveCaseIfComplete } from "@/lib/case-compliance-approval";
import { checkRequirement, complianceUpdateError, type EvidenceDocument } from "@/lib/compliance-evidence-rules";
import { CASE_COMPLIANCE_ROLES } from "@/lib/constants";

/**
 * GET: List all compliance checks for a case
 * PATCH: Update a specific compliance check (pass/fail/waive)
 */

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data, error } = await supabase
    .from("case_compliance_checks")
    .select("*, checker:users!case_compliance_checks_checked_by_fkey(id, full_name, email)")
    .eq("case_id", id)
    .order("sort_order", { ascending: true });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const { data: documents, error: documentsError } = await supabase
    .from("case_documents")
    .select("document_type, label, is_required, status")
    .eq("case_id", id);
  if (documentsError) {
    return NextResponse.json({ error: documentsError.message }, { status: 500 });
  }
  const withRequirements = (data ?? []).map((check) => ({
    ...check,
    requirement: checkRequirement(check.check_name, (documents ?? []) as EvidenceDocument[]),
  }));

  // Compute summary
  const total = data?.length || 0;
  const passed = data?.filter((c) => c.status === "passed").length || 0;
  const failed = data?.filter((c) => c.status === "failed").length || 0;
  const waived = data?.filter((c) => c.status === "waived").length || 0;
  const pending = data?.filter((c) => c.status === "pending").length || 0;

  return NextResponse.json({
    data: withRequirements,
    summary: {
      total,
      passed,
      failed,
      waived,
      pending,
      allPassed: (passed + waived) === total && total > 0,
    },
  });
}

export async function PATCH(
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
  const checkId = body.check_id as string;

  if (!checkId) {
    return NextResponse.json(
      { error: "check_id is required" },
      { status: 400 }
    );
  }

  const result = updateComplianceCheckSchema.safeParse(body);

  if (!result.success) {
    return NextResponse.json(
      { error: "Validation failed", details: result.error.issues },
      { status: 400 }
    );
  }

  // Verify the check belongs to this case
  const { data: existingCheck, error: fetchError } = await supabase
    .from("case_compliance_checks")
    .select("id, status, case_id, check_name")
    .eq("id", checkId)
    .eq("case_id", caseId)
    .single();

  if (fetchError || !existingCheck) {
    return NextResponse.json(
      { error: "Compliance check not found" },
      { status: 404 }
    );
  }

  const { data: dbUser } = await supabase
    .from("users")
    .select("id, role")
    .eq("auth_id", user.id)
    .single();

  if (!dbUser || !(CASE_COMPLIANCE_ROLES as readonly string[]).includes(dbUser.role)) {
    return NextResponse.json({ error: "Not authorized to update compliance checks" }, { status: 403 });
  }

  const { data: documents, error: documentsError } = await supabase
    .from("case_documents")
    .select("document_type, label, is_required, status")
    .eq("case_id", caseId);
  if (documentsError) {
    return NextResponse.json({ error: documentsError.message }, { status: 500 });
  }
  const blocked = complianceUpdateError({
    status: result.data.status,
    checkName: existingCheck.check_name,
    documents: (documents ?? []) as EvidenceDocument[],
    note: result.data.notes,
    role: dbUser.role,
  });
  if (blocked) {
    return NextResponse.json({ error: blocked }, { status: 409 });
  }

  const { data: updatedCheck, error: updateError } = await supabase
    .from("case_compliance_checks")
    .update({
      status: result.data.status,
      notes: result.data.notes,
      checked_by: dbUser?.id,
      checked_at: new Date().toISOString(),
    })
    .eq("id", checkId)
    .select("*")
    .single();

  if (updateError) {
    return NextResponse.json(
      { error: updateError.message },
      { status: 500 }
    );
  }

  await approveCaseIfComplete(supabase, caseId);

  // Audit log
  if (dbUser?.id) {
    logAudit(supabase, {
      entityType: "case",
      entityId: caseId,
      action: "update",
      performedBy: dbUser.id,
      changes: {
        compliance_check: {
          old: existingCheck.status,
          new: result.data.status,
        },
      },
    });
  }

  await activateCaseIfReady(await createAdminClient(), caseId, "compliance_check");

  return NextResponse.json({ data: updatedCheck });
}
