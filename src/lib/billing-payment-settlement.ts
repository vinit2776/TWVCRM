import { activateCaseIfReady } from "@/lib/case-auto-activation";
import { resumeHeldSigning } from "@/lib/agreement-completion";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isHandoffV2Enabled, handleStatementPaid } from "@/lib/tally-handoff-server";
import { computeSettlement, type SettlementPaymentStatus } from "@/lib/settlement";
import { advanceCaseStage } from "@/lib/case-status-events";
import { completeVoRenewal } from "@/lib/vo-renewal-completion";

/**
 * A paid one-off case invoice (`vo_case`) is what moves its case to Paid.
 * Shared by the manual/recorded settlement path and the Razorpay webhook,
 * which keeps its own settlement code and used to skip this step. Safe to
 * call twice: advanceCaseStage never moves a case backwards.
 */
export async function advanceCaseForPaidStatement(
  supabase: SupabaseClient,
  statement: { case_id?: string | null; statement_type?: string | null } | null | undefined,
): Promise<void> {
  if (statement?.case_id && statement.statement_type === "vo_case") {
    await advanceCaseStage(supabase, statement.case_id, "paid");
  }
}

/**
 * Shared tail of "a payment landed on a statement": recompute settlement
 * status from every billing_payments row, persist it, and — only on the
 * transition into "paid" — fire the same downstream chain the manual
 * Record Payment route always fired (GST invoice auto-gen, or v2 handoff).
 *
 * Extracted so a second payment-creation path (deposit-adjustment approval,
 * which inserts its billing_payments row via an RPC rather than this route)
 * doesn't silently skip settlement/GST-invoice logic. Deliberately excludes
 * the Tally receipt-voucher reverse-sync — that's for real cash movements
 * reconciled against a bank statement, not an internal deposit-to-invoice
 * book entry, which is why the deposit-adjustment feature emails accounts
 * to update Tally manually instead of auto-syncing.
 */
export async function finalizeBillingPayment(
  supabase: SupabaseClient,
  params: {
    statementId: string;
    statementTotalAmount: number | string | null;
    previousPaymentStatus: string;
    reason: string; // passed through to handleStatementPaid for its own logging
    /** The user who recorded this payment, when one exists — surfaced on the
     *  statement timeline's state-change entries. Omit for system-triggered
     *  settlement (Razorpay webhook), which has no human actor. */
    performedBy?: string | null;
  }
): Promise<{ paymentStatus: SettlementPaymentStatus; totalPaid: number; balanceDue: number }> {
  const { statementId, statementTotalAmount, previousPaymentStatus, reason, performedBy = null } = params;

  const { data: allPayments } = await supabase
    .from("billing_payments")
    .select("amount, tds_amount")
    .eq("billing_statement_id", statementId);

  const settlement = computeSettlement(statementTotalAmount, allPayments);
  const newPaymentStatus = settlement.paymentStatus;

  if (newPaymentStatus !== previousPaymentStatus) {
    await supabase
      .from("billing_statements")
      .update({ payment_status: newPaymentStatus })
      .eq("id", statementId);
  }

  if (newPaymentStatus === "paid" && previousPaymentStatus !== "paid") {
    // Every route that settles a payment funnels through here, so this is the
    // one place a VO case's stage needs to learn about it.
    const { data: stmt } = await supabase
      .from("billing_statements")
      .select("case_id, statement_type")
      .eq("id", statementId)
      .maybeSingle();
    await advanceCaseForPaidStatement(supabase, stmt);
    if (stmt?.case_id) {
      await resumeHeldSigning(supabase, stmt.case_id);
      await activateCaseIfReady(supabase, stmt.case_id, "payment_received");
    }
    if (stmt?.case_id && stmt.statement_type === "vo_renewal") {
      // A renewal paid any way other than its Razorpay link (bank transfer
      // recorded by accounts, or a verified Report paid) renews the case
      // here. Never fails the payment that was just recorded.
      try {
        await completeVoRenewal(supabase, { statementId, performedBy, source: "recorded_payment" });
      } catch (err) {
        console.error("[billing-payment-settlement] VO renewal completion failed:", err);
      }
    }

    const v2Enabled = await isHandoffV2Enabled(supabase);
    if (v2Enabled) {
      await handleStatementPaid(supabase, statementId, reason, performedBy);
    } else {
      try {
        const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "https://twv-crm.vercel.app").trim();
        fetch(`${appUrl}/api/billing-statements/${statementId}/generate-gst-invoice`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-internal-secret": process.env.CRON_SECRET || "",
          },
          body: JSON.stringify({ skipAuth: true }),
        }).catch((err) => console.error("[billing-payment-settlement] GST invoice auto-gen failed:", err));
      } catch (err) {
        console.error("[billing-payment-settlement] Could not trigger GST invoice generation:", err);
      }
    }
  }

  return {
    paymentStatus: newPaymentStatus,
    totalPaid: settlement.totalPaid,
    balanceDue: settlement.balanceDue,
  };
}
