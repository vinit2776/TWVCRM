import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { canCancelInvoice, classifyForCancel } from "@/lib/invoice-cancel";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { cancelPaymentLink } from "@/lib/invoice-cancel-execute";

/**
 * POST /api/billing-statements/[id]/cancel
 *
 * Starts the cancellation of an invoice from Accounts Receivable.
 *
 * A CRM proforma (PI) is only *requested* here: it stays live until a
 * different admin approves it (POST .../approve-cancel), which then voids it,
 * kills the payment link and frees its usage. Nothing is sent to the customer.
 * Unlike /void, no replacement draft is created.
 *
 * Roles: admin, manager. Accounts cannot cancel.
 * Blocked when any payment is recorded (reverse it first).
 *
 * A Tally-issued GST invoice cannot just be voided — Accounts must issue a
 * credit note in Tally. For those this route only *requests* the cancellation:
 * reminders stop, the payment link is cancelled, and a task appears in the
 * Tally Inbox. The invoice is voided later by upload-credit-note.
 *
 * Body (JSON): { reason: string } — at least 10 characters, audited.
 */
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase
    .from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !canCancelInvoice(dbUser.role)) {
    return NextResponse.json({ error: "Only admin or manager can cancel an invoice" }, { status: 403 });
  }

  const body = await request.json().catch(() => ({})) as { reason?: string };
  const reason = body.reason?.trim() ?? "";
  if (reason.length < 10) {
    return NextResponse.json({ error: "Please give a reason (at least 10 characters)" }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: statement } = await admin
    .from("billing_statements")
    .select(
      "id, status, payment_status, voided_at, statement_number, notes, gst_invoice_number, tally_invoice_number, " +
      "issuance_channel, cancellation_requested_at, pi_cancel_requested_at, statement_number, proposal_id, case_id, aggregator_id, invoice_id, razorpay_payment_link_id",
    )
    .eq("id", id)
    .maybeSingle();
  if (!statement) return NextResponse.json({ error: "Statement not found" }, { status: 404 });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- select() string is dynamic, so the row type is untyped
  const s = statement as any;
  const verdict = classifyForCancel(s);
  if (verdict.kind !== "pi" && verdict.kind !== "gst") {
    return NextResponse.json({ error: verdict.reason }, { status: 409 });
  }

  const { count: paymentCount } = await admin
    .from("billing_payments")
    .select("id", { count: "exact", head: true })
    .eq("billing_statement_id", id);
  if ((paymentCount ?? 0) > 0) {
    return NextResponse.json(
      { error: "A payment is already recorded on this invoice. Reverse it first, then cancel." },
      { status: 409 },
    );
  }

  if (verdict.kind === "gst") {
    const { error: reqErr } = await admin
      .from("billing_statements")
      .update({
        cancellation_requested_at: new Date().toISOString(),
        cancellation_requested_by: dbUser.id,
        cancellation_reason: reason,
      })
      .eq("id", id)
      .is("cancellation_requested_at", null)
      .is("voided_at", null);
    if (reqErr) return NextResponse.json({ error: reqErr.message }, { status: 500 });

    await cancelPaymentLink(admin, s.razorpay_payment_link_id);

    // Tell Accounts there is a credit note to issue. Failure to notify must
    // not undo the request — the Tally Inbox lists it either way.
    try {
      const { data: accounts } = await admin.from("users").select("id").eq("role", "accounts").eq("is_active", true);
      await createNotificationsForUsers((accounts || []).map((u: { id: string }) => u.id), {
        type: "invoice_cancellation_requested",
        title: `Credit note needed: ${s.tally_invoice_number}`,
        body: `${s.statement_number} must be cancelled. Reason: ${reason}`,
        url: "/accounting/inbox",
        entityType: "billing_statement",
        entityId: id,
      });
    } catch {
      console.warn("[statement cancel] accounts notification failed (non-fatal)");
    }

    logAudit(supabase, {
      entityType: "billing_statement",
      entityId: id,
      action: "update",
      performedBy: dbUser.id,
      changes: { cancellation_requested: { old: null, new: reason } },
    });
    return NextResponse.json({ success: true, requested: true });
  }

  // Park the request; the proforma stays live until another admin approves.
  const { data: parked, error: reqErr } = await admin
    .from("billing_statements")
    .update({
      pi_cancel_requested_at: new Date().toISOString(),
      pi_cancel_requested_by: dbUser.id,
      pi_cancel_reason: reason,
    })
    .eq("id", id)
    .is("pi_cancel_requested_at", null)
    .is("voided_at", null)
    .select("id");
  if (reqErr) return NextResponse.json({ error: reqErr.message }, { status: 500 });
  if (!parked || parked.length === 0) {
    return NextResponse.json({ error: "A cancellation is already waiting for approval on this invoice." }, { status: 409 });
  }

  // Tell the other admins. Failure to notify must not undo the request — the
  // Receivables row shows it either way.
  try {
    const { data: admins } = await admin.from("users").select("id").eq("role", "admin").eq("is_active", true).neq("id", dbUser.id);
    await createNotificationsForUsers((admins || []).map((u: { id: string }) => u.id), {
      type: "invoice_cancel_approval_needed",
      title: `Approve cancelling ${s.statement_number}?`,
      body: `Reason: ${reason}`,
      url: "/accounting/receivables",
      entityType: "billing_statement",
      entityId: id,
    });
  } catch {
    console.warn("[statement cancel] admin notification failed (non-fatal)");
  }

  logAudit(supabase, {
    entityType: "billing_statement",
    entityId: id,
    action: "update",
    performedBy: dbUser.id,
    changes: { pi_cancel_requested: { old: null, new: reason } },
  });

  return NextResponse.json({ success: true, awaitingApproval: true });
}
