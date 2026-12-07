import { CASE_BILLING_SELECT, caseBillingOf, type CaseBillingRow } from "@/lib/case-billing";
import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { parseVoReminderMode } from "@/lib/vo-reminder-plan";
import { buildActivationView, type ActivationStatement } from "@/lib/case-activation";
import { caseTermIsPaid } from "@/lib/vo-execution-gate";

/** GET: what is still pending before a case goes live, and its payment follow-ups. */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [caseRes, docsRes, checksRes, agreementRes, statementsRes, termPaid] = await Promise.all([
    supabase
      .from("cases")
      .select(`status, ${CASE_BILLING_SELECT}`)
      .eq("id", id)
      .single(),
    supabase.from("case_documents").select("label, is_required, status").eq("case_id", id),
    supabase.from("case_compliance_checks").select("check_name, status").eq("case_id", id).order("sort_order", { ascending: true }),
    supabase
      .from("case_agreements")
      .select("status")
      .eq("case_id", id)
      .eq("type", "leave_license")
      .order("created_at", { ascending: false })
      .limit(1),
    supabase
      .from("billing_statements")
      .select("id, statement_number, status, payment_status, total_amount, due_date, contract_id, proposal_id, invoice_id, reminder_count, last_reminder_sent_at, cancellation_requested_at, proforma_sent_at, emailed_at, tally_delivered_at, created_at, reminder_enrolled_at")
      .eq("case_id", id)
      .in("statement_type", ["vo_case", "vo_renewal"])
      .is("voided_at", null)
      .order("created_at", { ascending: false }),
    caseTermIsPaid(supabase, id),
  ]);

  if (caseRes.error || !caseRes.data) {
    return NextResponse.json({ error: "Case not found" }, { status: 404 });
  }
  // A failed read must not look like "nothing there": that would report a
  // requirement as done, or an invoice as missing.
  const failed = docsRes.error ?? checksRes.error ?? agreementRes.error ?? statementsRes.error;
  if (failed) {
    return NextResponse.json({ error: failed.message }, { status: 500 });
  }

  // Service client: the switch is in app settings, which not every role can read.
  const { data: settings } = await createAdminClient()
    .from("app_settings")
    .select("key, value")
    .in("key", ["vo_reminders_mode", "vo_reminders_go_live_at"]);
  const setting = (key: string) => settings?.find((s) => s.key === key)?.value ?? null;

  const billing = caseBillingOf(caseRes.data as unknown as CaseBillingRow);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

  return NextResponse.json({
    data: buildActivationView({
      status: (caseRes.data as unknown as { status: string }).status,
      aggregatorId: (caseRes.data as unknown as CaseBillingRow).aggregator_id ?? null,
      billingMethod: billing.timing,
      documents: docsRes.data ?? [],
      checks: checksRes.data ?? [],
      agreementStatus: agreementRes.data?.[0]?.status ?? null,
      statements: (statementsRes.data ?? []) as ActivationStatement[],
      termPaid,
      today,
      voReminders: {
        mode: parseVoReminderMode(setting("vo_reminders_mode")),
        goLiveAt: setting("vo_reminders_go_live_at") || null,
      },
    }),
  });
}
