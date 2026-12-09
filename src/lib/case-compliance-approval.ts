/**
 * A case is approved only when both halves are done: every compliance check
 * passed or waived, and every required document approved or waived. Called
 * after a change to either, since either can be the last.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { advanceCaseStage } from "@/lib/case-status-events";
import { requiredDocumentsSettled, type EvidenceDocument } from "@/lib/compliance-evidence-rules";

export async function approveCaseIfComplete(supabase: SupabaseClient, caseId: string): Promise<void> {
  const [checks, documents] = await Promise.all([
    supabase.from("case_compliance_checks").select("status").eq("case_id", caseId),
    supabase.from("case_documents").select("document_type, label, is_required, status").eq("case_id", caseId),
  ]);
  // A failed read must never approve a case.
  if (checks.error || documents.error || !checks.data?.length) return;
  if (!checks.data.every((c) => c.status === "passed" || c.status === "waived")) return;
  if (!requiredDocumentsSettled((documents.data ?? []) as EvidenceDocument[])) return;

  await supabase
    .from("cases")
    .update({ compliance_passed: true, compliance_passed_at: new Date().toISOString() })
    .eq("id", caseId);
  await advanceCaseStage(supabase, caseId, "internal_approved");
}
