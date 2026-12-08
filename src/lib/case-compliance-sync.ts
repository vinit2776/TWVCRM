/**
 * Keeps document-based compliance checks in step with the documents: they pass
 * once what they are judged against is approved, and reopen if it stops being.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logAudit } from "@/lib/audit";
import { approveCaseIfComplete } from "@/lib/case-compliance-approval";
import { checkRequirement, type EvidenceDocument } from "@/lib/compliance-evidence-rules";

export const AUTO_PASS_NOTE = "Passed from approved documents";
const REOPEN_NOTE = "Reopened: a document it relied on is no longer approved";

export interface SyncCheck {
  id: string;
  check_name: string;
  status: string;
}

export function planComplianceSync(checks: SyncCheck[], documents: EvidenceDocument[]) {
  const pass: SyncCheck[] = [];
  const reopen: SyncCheck[] = [];
  for (const check of checks) {
    const requirement = checkRequirement(check.check_name, documents);
    if (check.status === "passed" && requirement.missing.length) {
      reopen.push(check);
    } else if (
      check.status === "pending" &&
      (requirement.mode === "auto" || requirement.mode === "derived") &&
      !requirement.missing.length &&
      // Waiving every document leaves nothing to pass on; a person decides that.
      documents.some((d) => requirement.needs.includes(d.label) && d.status === "approved")
    ) {
      pass.push(check);
    }
  }
  return { pass, reopen };
}

/** Call after any change to a case's documents. */
export async function syncComplianceWithDocuments(supabase: SupabaseClient, caseId: string, actorId: string): Promise<void> {
  const [checks, documents] = await Promise.all([
    supabase.from("case_compliance_checks").select("id, check_name, status").eq("case_id", caseId),
    supabase.from("case_documents").select("document_type, label, is_required, status").eq("case_id", caseId),
  ]);
  // A failed read must neither pass nor reopen anything.
  if (checks.error || documents.error) return;

  const { pass, reopen } = planComplianceSync((checks.data ?? []) as SyncCheck[], (documents.data ?? []) as EvidenceDocument[]);
  const now = new Date().toISOString();
  if (pass.length) {
    await supabase
      .from("case_compliance_checks")
      .update({ status: "passed", notes: AUTO_PASS_NOTE, checked_by: actorId, checked_at: now })
      .in("id", pass.map((c) => c.id));
  }
  if (reopen.length) {
    await supabase
      .from("case_compliance_checks")
      .update({ status: "pending", notes: REOPEN_NOTE, checked_by: null, checked_at: null })
      .in("id", reopen.map((c) => c.id));
    await supabase.from("cases").update({ compliance_passed: false, compliance_passed_at: null }).eq("id", caseId);
  }
  if (pass.length || reopen.length) {
    logAudit(supabase, {
      entityType: "case",
      entityId: caseId,
      action: "update",
      performedBy: actorId,
      changes: {
        ...(pass.length ? { compliance_passed_from_documents: { old: null, new: pass.map((c) => c.check_name).join("; ") } } : {}),
        ...(reopen.length ? { compliance_reopened: { old: null, new: reopen.map((c) => c.check_name).join("; ") } } : {}),
      },
    });
  }
  await approveCaseIfComplete(supabase, caseId);
}
