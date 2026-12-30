import { NextRequest, NextResponse } from "next/server";
import { canFinalizeStatement } from "@/lib/click-confidence/billing-actions";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit, diffChanges, logView } from "@/lib/audit";
import { messaging } from "@/lib/whatsapp";
import { bookingChargeView } from "@/lib/booking-usage-line";
import { gstResendSource } from "@/lib/gst-resend";

export const maxDuration = 30;

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: statement, error } = await supabase
    .from("billing_statements")
    .select(
      "*, contract:contracts!billing_statements_contract_id_fkey(id, contract_number, title, billing_mode), booking:bookings!billing_statements_booking_id_fkey(id, booking_number, booking_date, guest_name), lead:leads!billing_statements_lead_id_fkey(id, first_name, last_name, company, email), case:cases!billing_statements_case_id_fkey(id, case_number, client_name, client_company_name, client_email, client_phone, client_gst_number, bill_to, aggregator:aggregators!cases_aggregator_id_fkey(id, name, primary_email, primary_phone, gst_number)), aggregator:aggregators!billing_statements_aggregator_id_fkey(id, name, primary_email, primary_phone, gst_number), written_off_by_user:users!billing_statements_written_off_by_fkey(full_name), held_by_user:users!billing_statements_held_by_fkey(full_name)"
    )
    .eq("id", id)
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!statement) return NextResponse.json({ error: "Billing statement not found" }, { status: 404 });

  // Fetch associated usage charges — include waiver fields and the waivers' user name
  const { data: usageCharges } = await supabase
    .from("usage_charges")
    .select("*, waived_by_user:users!usage_charges_waived_by_fkey(full_name), booking:bookings!usage_charges_booking_id_fkey(id, booking_number, check_in_at, check_out_at), contract_facility:contract_facilities!usage_charges_contract_facility_id_fkey(name)")
    .eq("billing_statement_id", id)
    .order("charge_date", { ascending: true });

  // Fetch facility usage records for this statement's accounting period.
  // These are service overages (e.g. conference room hours beyond free quota)
  // stored in facility_usage_records and rolled into the statement's usage_amount
  // at billing time. We surface them here as named line items so the statement
  // view can render them individually rather than as an opaque lump sum.
  let facilityCharges: Array<{
    id: string;
    name: string;
    unit: string;
    quantity_used: number;
    free_quota_applied: number;
    billable_quantity: number;
    unit_price: number;
    total_charge: number;
    waived_at: string | null;
    waive_reason: string | null;
  }> = [];

  // Scoped by billing_statement_id (see 00563_usage_billing_engine.sql) —
  // previously this had to fall back to accounting_period_id + contract_id
  // since there was no direct link, which could pull in rows belonging to a
  // different statement for the same period (e.g. a supplemental).
  {
    const { data: facRecords } = await supabase
      .from("facility_usage_records")
      .select(`
        id,
        quantity_used,
        free_quota_applied,
        billable_quantity,
        unit_price,
        total_charge,
        waived_at,
        waive_reason,
        contract_facility:contract_facilities!facility_usage_records_contract_facility_id_fkey(name, unit)
      `)
      .eq("billing_statement_id", id)
      .gt("total_charge", 0)
      .order("created_at", { ascending: true });

    facilityCharges = (facRecords || []).map((r) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const fac = r.contract_facility as any;
      return {
        id: r.id as string,
        name: fac?.name || "Facility usage",
        unit: fac?.unit || "unit",
        quantity_used: Number(r.quantity_used || 0),
        free_quota_applied: Number(r.free_quota_applied || 0),
        billable_quantity: Number(r.billable_quantity || 0),
        unit_price: Number(r.unit_price || 0),
        total_charge: Number(r.total_charge || 0),
        waived_at: r.waived_at ?? null,
        waive_reason: r.waive_reason ?? null,
      };
    });
  }

  // Fetch service usage records for this statement (if any linked)
  let serviceCharges: Array<{
    id: string;
    service_name: string;
    quantity_used: number;
    quota: number;
    overage: number;
    rate: number;
    amount: number;
    waived_at: string | null;
    waive_reason: string | null;
  }> = [];

  if (statement.contract_id) {
    const { data: svcRecords } = await supabase
      .from("service_usage_records")
      .select(`
        id, quantity_used, quota_snapshot, overage_quantity, overage_rate_snapshot, amount, waived_at, waive_reason,
        service:service_catalog!service_usage_records_service_id_fkey(name)
      `)
      .eq("billing_statement_id", id);

    serviceCharges = (svcRecords || []).map((r) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const svc = r.service as any;
      return {
        id: r.id as string,
        service_name: (Array.isArray(svc) ? svc[0]?.name : svc?.name) || "Service",
        quantity_used: Number(r.quantity_used || 0),
        quota: Number(r.quota_snapshot || 0),
        overage: Number(r.overage_quantity || 0),
        rate: Number(r.overage_rate_snapshot || 0),
        amount: Number(r.amount || 0),
        waived_at: r.waived_at ?? null,
        waive_reason: r.waive_reason ?? null,
      };
    });
  }

  // Fetch auto-rolled booking line items (bookings done in this period under the contract)
  let bookingCharges: Array<{
    id: string;
    booking_number: string;
    date: string;
    space: string;
    time: string;
    duration: string;
    amount: number;
    is_free: boolean;
  }> = [];

  if (statement.contract_id && statement.line_items) {
    // Pull from line_items JSONB if available (already structured)
    const sections = statement.line_items as Array<{ type: string; items: Record<string, unknown>[] }>;
    const bookingSec = sections.find((s) => s.type === "booking_usage");
    if (bookingSec) {
      bookingCharges = bookingSec.items.map((item) => ({
        id: String(item.booking_id || ""),
        booking_number: String(item.booking_number || ""),
        date: String(item.date || ""),
        space: String(item.space || ""),
        time: String(item.time || ""),
        duration: String(item.duration || ""),
        amount: Number(item.amount || 0),
        is_free: item.note === "Free quota",
      }));
    }
  }

  // Fetch payment history for this statement
  const { data: billingPayments } = await supabase
    .from("billing_payments")
    .select("id, amount, tds_amount, payment_date, payment_mode, payment_reference, razorpay_payment_id, recorded_by_user:users!billing_payments_recorded_by_fkey(full_name)")
    .eq("billing_statement_id", id)
    .order("payment_date", { ascending: true });

  const { data: dbUser } = await supabase.from("users").select("id").eq("auth_id", user.id).single();
  if (dbUser?.id) {
    await logView(supabase, { entityType: "billing_statement", entityId: id, performedBy: dbUser.id });
  }

  // supplements_statement_id -> statement_number: a plain follow-up query
  // rather than a PostgREST embed, since billing_statements self-references
  // via two FKs (this one and voided_statement_id) and the embed syntax
  // can't disambiguate which relationship "billing_statements!..." means.
  let supplementsOriginal: { statement_number: string } | null = null;
  if (statement.supplements_statement_id) {
    const { data: original } = await supabase
      .from("billing_statements")
      .select("statement_number")
      .eq("id", statement.supplements_statement_id)
      .maybeSingle();
    supplementsOriginal = original ?? null;
  }

  // Which PDF "Resend Email" would send. Admin client, existence only: a role
  // that can't read Tally uploads would otherwise look like there is none, and
  // be offered the older CRM copy instead. If the check fails, offer nothing.
  let gstResend: ReturnType<typeof gstResendSource> = null;
  if (statement.gst_invoice_number) {
    const admin = await createAdminClient();
    const { data: uploads, error: uploadErr } = await admin
      .from("gst_invoice_uploads")
      .select("id")
      .eq("billing_statement_id", id)
      .is("superseded_by", null)
      .limit(1);
    if (uploadErr) console.error("[billing-statements] GST upload check failed:", uploadErr.message);
    else gstResend = gstResendSource({ ...statement, hasTallyUpload: uploads.length > 0 });
  }

  return NextResponse.json({
    data: {
      ...statement,
      gst_resend_source: gstResend,
      supplements: supplementsOriginal,
      // booking_view is null for anything that is not a booking charge; the statement view then keeps its single-line rendering.
      usage_charges: (usageCharges || []).map((c) => ({ ...c, booking_view: bookingChargeView(c) })),
      facility_charges: facilityCharges,
      service_charges: serviceCharges,
      booking_charges: bookingCharges,
      billing_payments: billingPayments || [],
    },
  });
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Fetch old statement for diff and status validation
  const { data: oldStatement } = await supabase
    .from("billing_statements")
    .select("*")
    .eq("id", id)
    .single();

  if (!oldStatement) return NextResponse.json({ error: "Billing statement not found" }, { status: 404 });

  const body = await request.json();
  const allowedFields: Record<string, unknown> = {};

  // Resolve the calling user's DB id (needed for actor columns)
  const { data: dbUserEarly } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();

  // Revert finalized → draft (admin/manager only)
  if (body.action === "revert_to_draft") {
    if (!dbUserEarly || !["admin", "manager"].includes(dbUserEarly.role)) {
      return NextResponse.json(
        { error: "Only admin or manager can revert a finalized statement to draft" },
        { status: 403 }
      );
    }
    if (oldStatement.status !== "finalized") {
      return NextResponse.json(
        { error: "Only finalized statements can be reverted to draft" },
        { status: 400 }
      );
    }
    allowedFields.status = "draft";
    allowedFields.finalized_at = null;
    allowedFields.finalized_by = null;
  }

  // Handle status transitions
  if (body.status !== undefined) {
    const currentStatus = oldStatement.status;
    const newStatus = body.status;

    if (currentStatus === "draft" && newStatus === "finalized") {
      // Finalizing texts the customer (below), so only the roles that send bills may do it.
      if (!dbUserEarly || !canFinalizeStatement(dbUserEarly.role)) {
        return NextResponse.json(
          { error: "Only admin, manager, accounts or sales rep can finalize a statement" },
          { status: 403 }
        );
      }
      allowedFields.status = "finalized";
      allowedFields.finalized_at = new Date().toISOString();
      if (dbUserEarly?.id) allowedFields.finalized_by = dbUserEarly.id;
    } else if (currentStatus === "finalized" && newStatus === "exported") {
      allowedFields.status = "exported";
      allowedFields.exported_at = new Date().toISOString();
    } else {
      return NextResponse.json(
        { error: `Cannot transition from "${currentStatus}" to "${newStatus}"` },
        { status: 400 }
      );
    }
  }

  // Mark as accounted — admin/manager/accounts only
  if (body.accounted === true) {
    if (!dbUserEarly || !["admin", "manager", "accounts"].includes(dbUserEarly.role)) {
      return NextResponse.json({ error: "Only admin, manager, or accounts can mark as accounted" }, { status: 403 });
    }
    if (!oldStatement.gst_invoice_number) {
      return NextResponse.json({ error: "GST invoice must be generated before marking as accounted" }, { status: 400 });
    }
    allowedFields.accounted = true;
    allowedFields.accounted_at = new Date().toISOString();
    allowedFields.accounted_by = dbUserEarly.id;
  }

  // Allow updating notes
  if (body.notes !== undefined) allowedFields.notes = body.notes;

  if (Object.keys(allowedFields).length === 0) {
    return NextResponse.json({ error: "No valid fields" }, { status: 400 });
  }

  const { data, error } = await supabase
    .from("billing_statements")
    .update(allowedFields)
    .eq("id", id)
    .select("*")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // NOTE: Tally GST-invoice issuance is NOT triggered at finalize. It is routed
  // at the GST-generation moment (dispatchGstDirect / generate-gst-invoice /
  // convert-to-gst-early) via routeGstGenerationToTally — because proforma_first
  // statements generate their GST invoice only AFTER the PI is paid.

  // WhatsApp/SMS notification when statement is finalized — fire-and-forget
  if (body.status === "finalized" && oldStatement.lead_id && data) {
    (async () => {
      const { data: lead } = await supabase
        .from("leads")
        .select("first_name, last_name, company, phone, mobile")
        .eq("id", oldStatement.lead_id)
        .single();

      const phone = (lead?.mobile || lead?.phone) as string | null | undefined;
      if (lead && phone && body.send_sms !== false) {
        const customerName = lead.company
          ?? `${lead.first_name ?? ""} ${lead.last_name ?? ""}`.trim();
        const amount = `₹${((data.total_amount as number) ?? 0).toLocaleString("en-IN")}`;
        messaging.billingStatementReady(
          phone,
          customerName,
          (data.statement_number as string) ?? id.slice(0, 8),
          amount,
          id
        ).catch(console.error);
      }
    })();
  }

  if (dbUserEarly?.id && oldStatement) {
    logAudit(supabase, {
      entityType: "billing_statement",
      entityId: id,
      action: "update",
      performedBy: dbUserEarly.id,
      changes: diffChanges(oldStatement as Record<string, unknown>, allowedFields),
    });
  }

  return NextResponse.json({ data });
}
