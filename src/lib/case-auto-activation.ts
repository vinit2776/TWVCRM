import type { SupabaseClient } from "@supabase/supabase-js";
import { CASE_PRE_ACTIVATION_STATUSES } from "@/lib/constants";
import { buildActivationView, type ActivationInput, type ActivationStatement } from "@/lib/case-activation";
import { CASE_BILLING_SELECT, caseBillingOf, type CaseBillingRow } from "@/lib/case-billing";
import { caseTermIsPaid } from "@/lib/vo-execution-gate";
import { isLegacyStampOnlyExecuted } from "@/lib/agreement-signature-state";
import { advanceCaseStage } from "@/lib/case-status-events";
import { logAudit } from "@/lib/audit";

/**
 * Everything the "what is still pending" list is built from. The case screen
 * and automatic activation read it the same way, so the list can't say done
 * while the case stays put.
 */
export async function loadActivationInput(
  db: SupabaseClient,
  caseId: string,
): Promise<(ActivationInput & { legacyStampOnly: boolean }) | null> {
  const [caseRes, docsRes, checksRes, agreementRes, statementsRes, termPaid] = await Promise.all([
    db.from("cases").select(`status, ${CASE_BILLING_SELECT}`).eq("id", caseId).single(),
    db.from("case_documents").select("label, is_required, status").eq("case_id", caseId),
    db.from("case_compliance_checks").select("check_name, status").eq("case_id", caseId).order("sort_order", { ascending: true }),
    db.from("case_agreements")
      .select("status, stamp_reference, company_stamped_at, customer_signed_at, leegality_status")
      .eq("case_id", caseId)
      .eq("type", "leave_license")
      .order("created_at", { ascending: false })
      .limit(1),
    db.from("billing_statements")
      .select("id, statement_number, status, payment_status, total_amount, due_date, contract_id, proposal_id, invoice_id, reminder_count, last_reminder_sent_at, cancellation_requested_at, proforma_sent_at, emailed_at, tally_delivered_at, created_at, reminder_enrolled_at")
      .eq("case_id", caseId)
      .in("statement_type", ["vo_case", "vo_renewal"])
      .is("voided_at", null)
      .order("created_at", { ascending: false }),
    caseTermIsPaid(db, caseId),
  ]);

  if (caseRes.error || !caseRes.data) return null;
  // A failed read must not look like "nothing there": that would report a
  // requirement as done, or an invoice as missing.
  const failed = docsRes.error ?? checksRes.error ?? agreementRes.error ?? statementsRes.error;
  if (failed) throw new Error(failed.message);

  const row = caseRes.data as unknown as CaseBillingRow & { status: string };
  const agreement = agreementRes.data?.[0] ?? null;
  return {
    status: row.status,
    aggregatorId: row.aggregator_id ?? null,
    billingMethod: caseBillingOf(row).timing,
    documents: docsRes.data ?? [],
    checks: checksRes.data ?? [],
    agreementStatus: agreement?.status ?? null,
    statements: (statementsRes.data ?? []) as ActivationStatement[],
    termPaid,
    today: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
    legacyStampOnly: !!agreement && isLegacyStampOnlyExecuted(agreement),
  };
}

/** Whether nothing is left to do before the case goes live. */
export function readyToActivate(input: ActivationInput & { legacyStampOnly?: boolean }): boolean {
  if (!(CASE_PRE_ACTIVATION_STATUSES as readonly string[]).includes(input.status)) return false;
  // "Executed" on our stamp alone has no customer signature behind it.
  if (input.legacyStampOnly) return false;
  return buildActivationView(input).pendingCount === 0;
}

/**
 * Make the case active if the last thing it was waiting for has just happened.
 * Called after each such event. Forward only, never revives a lapsed case, and
 * never throws: the event that triggered it has already been saved.
 */
export async function activateCaseIfReady(db: SupabaseClient, caseId: string, trigger: string): Promise<boolean> {
  try {
    const input = await loadActivationInput(db, caseId);
    if (!input || !readyToActivate(input)) return false;
    await advanceCaseStage(db, caseId, "active");
    void logAudit(db, {
      entityType: "case",
      entityId: caseId,
      action: "update",
      performedBy: "system:auto-activation",
      changes: { status: { old: input.status, new: "active" }, trigger: { old: null, new: trigger } },
    });
    return true;
  } catch (err) {
    console.error(`[auto-activation] case ${caseId} (${trigger}):`, err instanceof Error ? err.message : err);
    return false;
  }
}
