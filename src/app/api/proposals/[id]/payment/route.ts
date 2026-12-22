import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { canRecordPayments } from "@/lib/constants";
import { parseReceiptForm, uploadReceiptProof } from "@/lib/receipt-input";
import { instalmentErrorMessage } from "@/lib/deposit-instalments";
import { finalizeBillingPayment } from "@/lib/billing-payment-settlement";
import { closeReportForRecordedPayment } from "@/lib/queries/close-report-on-payment";
import { OVERPAYMENT_CODE, overpaymentMessage } from "@/lib/overpayment-guard";
import { loadFirstPaymentStatement } from "@/lib/proposal-first-payment-server";

/**
 * POST /api/proposals/[id]/payment
 * Records a manually-verified payment of the proposal's monthly / pro-rata
 * first invoice (bank transfer, cheque, cash).
 *
 * The sibling of /api/proposals/[id]/deposit-payment, which has covered the
 * security deposit for a long time. Until this existed, proposals.payment_status
 * could only be flipped by the Razorpay webhook, so a first invoice settled by
 * NEFT left the proposal 'pending' and the contract activation gate with no exit
 * but the admin override.
 *
 * Deliberately does NOT email the customer, unlike the deposit route. By the
 * time this is used the customer has normally already been receipted — a GST
 * invoice raised against an ad-hoc invoice, or their own bank confirmation — so
 * a second "payment received" mail reads like a duplicate charge. The deposit
 * mail exists because a deposit has no other receipt path.
 *
 * The amount is whatever arrived; the payment is marked paid only when the
 * receipts add up. With a proforma statement the receipt goes on that statement
 * (billing_payments), so its balance stays in Receivables and settling it marks
 * the proposal paid. Without one it is kept in proposal_first_payment_receipts.
 *
 * Accepts multipart/form-data:
 *   - amount         (required) numeric string
 *   - payment_date   (optional) YYYY-MM-DD, defaults to today
 *   - reference      (optional) UTR / transaction ID
 *   - payment_medium (optional) neft | rtgs | upi | cheque | cash | razorpay
 *   - notes          (required, ≥10 chars) internal note for accounts
 *   - payment_proof  (optional) image or PDF
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: actor } = await supabase
    .from("users")
    .select("id, full_name, role")
    .eq("auth_id", user.id)
    .single();

  // Same roles as the deposit route — recording a payment is an accounts action.
  if (!actor || !canRecordPayments(actor.role)) {
    return NextResponse.json(
      { error: "Only admin or accounts can record a payment. Use \"Report paid\" to tell accounts about one." },
      { status: 403 },
    );
  }

  const input = parseReceiptForm(await request.formData());
  if ("error" in input) return NextResponse.json({ error: input.error }, { status: 400 });

  const { data: proposal } = await supabase
    .from("proposals")
    .select("id, payment_status, deposit_payment_status, security_deposit_months")
    .eq("id", id)
    .single();

  if (!proposal) return NextResponse.json({ error: "Proposal not found" }, { status: 404 });

  if (proposal.payment_status === "paid") {
    return NextResponse.json({ error: "This payment is already marked as paid" }, { status: 400 });
  }

  const admin = createAdminClient();
  const statement = await loadFirstPaymentStatement(admin, id);
  const proof = await uploadReceiptProof(supabase, input.proof, `proposals/${id}/payment-proof`);

  let complete: boolean;
  let balance: number;
  if (statement) {
    const guarded = await admin.rpc("record_billing_payment_guarded", {
      p_statement_id: statement.id,
      p_amount: input.amount,
      p_payment_date: input.receivedDate,
      p_payment_mode: input.medium || "bank_transfer",
      p_payment_reference: input.reference,
      p_proof_path: proof?.path ?? null,
      p_notes: input.notes,
      p_tds_amount: 0,
      p_tds_section: null,
      p_recorded_by: actor.id,
    });
    const outcome = (guarded.data as Array<{ success: boolean; error_code: string | null; outstanding: number | null; settled: number | null; payment: { id: string } | null }> | null)?.[0];
    if (guarded.error || !outcome) {
      console.error("[proposal-payment] record failed:", guarded.error?.message);
      return NextResponse.json({ error: "Could not record payment" }, { status: 500 });
    }
    if (!outcome.success || !outcome.payment) {
      const error = outcome.error_code === OVERPAYMENT_CODE
        ? overpaymentMessage({ outstanding: Number(outcome.outstanding ?? 0), settled: Number(outcome.settled ?? 0), attempted: input.amount })
        : "Could not record payment";
      return NextResponse.json({ error }, { status: 409 });
    }
    const settlement = await finalizeBillingPayment(supabase, {
      statementId: statement.id,
      statementTotalAmount: statement.total_amount,
      previousPaymentStatus: statement.payment_status,
      reason: "manual_payment_entry",
      performedBy: actor.id,
    });
    complete = settlement.paymentStatus === "paid";
    balance = settlement.balanceDue;
    await closeReportForRecordedPayment(admin, { id: outcome.payment.id }, { id: actor.id, role: actor.role, full_name: actor.full_name ?? "Accounts" });
  } else {
    const { data: res, error } = await admin.rpc("record_proposal_first_payment", {
      p_proposal_id: id,
      p_amount: input.amount,
      p_reference: input.reference,
      p_medium: input.medium,
      p_received_at: input.receivedAt,
      p_screenshot: proof?.url ?? null,
      p_recorded_by: actor.id,
      p_notes: input.notes,
    });
    if (error || !res?.success) {
      console.error("[proposal-payment] record failed:", error?.message || res?.error);
      return NextResponse.json({ error: instalmentErrorMessage(res?.error) }, { status: error ? 500 : 409 });
    }
    complete = !!res.complete;
    balance = Number(res.balance);
  }

  logAudit(supabase, {
    entityType: "proposal",
    entityId: id,
    action: "update",
    performedBy: actor.id,
    changes: {
      first_payment_received: { old: null, new: { amount: input.amount, reference: input.reference, medium: input.medium, received_on: input.receivedDate } },
      first_payment_balance: { old: null, new: balance },
    },
  }).catch(() => {});

  // Surfaced by the dialog so the person recording knows the contract is now
  // activatable rather than having to go and find out.
  const depositSettled =
    proposal.deposit_payment_status === "paid" ||
    Number(proposal.security_deposit_months || 0) === 0;

  return NextResponse.json({
    message: "Payment recorded successfully",
    complete,
    balance,
    deposit_settled: depositSettled,
  });
}
