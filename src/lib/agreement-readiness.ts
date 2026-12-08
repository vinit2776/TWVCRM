import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * We don't put our stamp on an agreement while the customer's papers are still
 * open. Returns what is outstanding, or null.
 */
export async function pendingBeforeStamp(db: SupabaseClient, caseId: string): Promise<string | null> {
  const [docs, checks] = await Promise.all([
    db.from("case_documents").select("label, is_required, status").eq("case_id", caseId),
    db.from("case_compliance_checks").select("check_name, status").eq("case_id", caseId),
  ]);
  // A failed read must not pass for "nothing outstanding".
  const error = docs.error ?? checks.error;
  if (error) throw new Error(`Could not check the case: ${error.message}`);

  const open = {
    documents: (docs.data ?? []).filter((d) => d.is_required && d.status !== "approved" && d.status !== "waived"),
    checks: (checks.data ?? []).filter((c) => c.status !== "passed" && c.status !== "waived"),
  };
  const parts = [
    open.documents.length ? `${open.documents.length} required document${open.documents.length === 1 ? "" : "s"} not approved` : null,
    open.checks.length ? `${open.checks.length} compliance check${open.checks.length === 1 ? "" : "s"} not passed` : null,
  ].filter(Boolean);
  return parts.length ? `Before stamping: ${parts.join(" and ")}. See the KYC and Compliance tabs.` : null;
}
