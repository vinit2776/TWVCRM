import { NextRequest, NextResponse } from "next/server";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import crypto from "crypto";
import { provisionBookingAccess } from "@/lib/provision-booking-access";
import { getCachedSetting } from "@/lib/app-settings-cache";
import { enqueueTallyReceiptVoucher } from "@/lib/tally/enqueue";
import { isHandoffV2Enabled, handleStatementPaid } from "@/lib/tally-handoff-server";
import { handleRenewalPayment } from "@/lib/vo-renewal";
import { computeSettlement } from "@/lib/settlement";
import { finalizeBillingPayment, advanceCaseForPaidStatement } from "@/lib/billing-payment-settlement";
import { resolveHsnCode } from "@/lib/e-invoice/sac-codes";
import { logAudit, diffChanges } from "@/lib/audit";
import { sendPartEmail } from "@/lib/deposit-instalment-email-server";
import { syncContractDepositFromParts } from "@/lib/deposit-instalment-server";
import { maybeCreateBookingGstTask } from "@/lib/booking-gst-task";
import { syncBookingPiStatement } from "@/lib/booking-pi-statement-server";
import { bookingPaymentTolerance } from "@/lib/booking-payment-rules";

export const dynamic = "force-dynamic";

// Create a service-role Supabase client (no cookies/user session for webhooks)
function createServiceClient() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

// Fire-and-forget receipt log — never blocks or throws.
function logWebhookReceipt(
  supabase: SupabaseClient,
  data: {
    event: string;
    razorpay_payment_id?: string | null;
    razorpay_order_id?: string | null;
    razorpay_payment_link_id?: string | null;
    entity?: string | null;
    outcome: "processed" | "ignored" | "error";
    outcome_detail?: string | null;
  }
) {
  supabase.from("razorpay_webhook_log").insert(data).then(
    () => {},
    (err) => console.error("[webhook-log] insert failed:", err)
  );
}

// POST — Razorpay webhook handler
export async function POST(request: NextRequest) {
  const supabase = createServiceClient();

  // Read raw body for signature verification
  const rawBody = await request.text();
  const signature = request.headers.get("x-razorpay-signature") || "";

  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  // Fetch webhook secret from settings (cached — avoids a DB round-trip on every webhook)
  const webhookSecret = await getCachedSetting(supabase, "razorpay_webhook_secret");

  if (!webhookSecret) {
    return NextResponse.json({ error: "Webhook secret not configured" }, { status: 500 });
  }

  // Verify webhook signature
  const expectedSignature = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody)
    .digest("hex");

  if (expectedSignature !== signature) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  // Parse payload
  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const event = payload.event as string;

  // Handle payment.captured event
  if (event === "payment.captured") {
    const paymentEntity = payload.payload?.payment?.entity;
    if (!paymentEntity) {
      return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
    }

    const orderId = paymentEntity.order_id as string | undefined;
    const paymentId = paymentEntity.id as string;

    if (!orderId) {
      logWebhookReceipt(supabase, { event, razorpay_payment_id: paymentId, outcome: "ignored", outcome_detail: "No order_id in payment" });
      return NextResponse.json({ status: "ignored", reason: "No order_id in payment" });
    }

    // Find the booking_payment by razorpay_order_id
    const { data: bookingPayment } = await supabase
      .from("booking_payments")
      .select("id, booking_id, status")
      .eq("razorpay_order_id", orderId)
      .single();

    if (!bookingPayment) {
      logWebhookReceipt(supabase, { event, razorpay_payment_id: paymentId, razorpay_order_id: orderId, outcome: "ignored", outcome_detail: "No matching payment record" });
      return NextResponse.json({ status: "ignored", reason: "No matching payment record" });
    }

    // Only update if still pending
    if (bookingPayment.status === "pending") {
      await supabase
        .from("booking_payments")
        .update({
          status: "verified",
          razorpay_payment_id: paymentId,
          payment_reference: paymentId,
        })
        .eq("id", bookingPayment.id);

      // Check if booking is now fully paid
      const { data: booking } = await supabase
        .from("bookings")
        .select("id, total_amount")
        .eq("id", bookingPayment.booking_id)
        .single();

      if (booking) {
        const { data: verifiedPayments } = await supabase
          .from("booking_payments")
          .select("amount")
          .eq("booking_id", bookingPayment.booking_id)
          .eq("status", "verified");

        const totalPaid = (verifiedPayments || []).reduce((sum, p) => sum + Number(p.amount), 0);

        if (totalPaid >= Number(booking.total_amount)) {
          await supabase
            .from("bookings")
            .update({ payment_status: "paid", payment_mode: "razorpay" })
            .eq("id", bookingPayment.booking_id);

          // Paid after checkout: the task is otherwise only created at checkout.
          await maybeCreateBookingGstTask(supabase, bookingPayment.booking_id);

          // Provision COSEC access PIN now that booking is confirmed paid.
          // Called directly (no HTTP self-fetch) to avoid serverless network fragility.
          provisionBookingAccess(bookingPayment.booking_id, { deliver: false }).catch((err) =>
            console.error("[webhook] COSEC provision failed:", err)
          );
        }
      }
      // Close or part-settle the PI's Receivables statement, if the booking has one.
      await syncBookingPiStatement(supabase, bookingPayment.booking_id);
    }

    logWebhookReceipt(supabase, { event, razorpay_payment_id: paymentId, razorpay_order_id: orderId, entity: "booking", outcome: "processed" });
    return NextResponse.json({ status: "ok" });
  }

  // Handle payment_link.paid event (Razorpay Payment Links)
  if (event === "payment_link.paid") {
    const paymentLinkEntity = payload.payload?.payment_link?.entity;
    const paymentEntity = payload.payload?.payment?.entity;

    if (!paymentLinkEntity) {
      return NextResponse.json({ error: "Invalid payment_link payload" }, { status: 400 });
    }

    const paymentLinkId = paymentLinkEntity.id;
    const amountPaid = paymentLinkEntity.amount_paid
      ? paymentLinkEntity.amount_paid / 100
      : paymentEntity?.amount
        ? paymentEntity.amount / 100
        : 0;
    const razorpayPaymentId = paymentEntity?.id || null;

    // Gap 2: Check if this payment link belongs to a prepaid purchase first
    const { data: purchase } = await supabase
      .from("prepaid_purchases")
      .select("id, payment_status")
      .eq("razorpay_payment_link_id", paymentLinkId)
      .maybeSingle();

    if (purchase && purchase.payment_status !== "paid") {
      await supabase
        .from("prepaid_purchases")
        .update({ payment_status: "paid", updated_at: new Date().toISOString() })
        .eq("id", purchase.id);
      logWebhookReceipt(supabase, { event, razorpay_payment_id: razorpayPaymentId, razorpay_payment_link_id: paymentLinkId, entity: "prepaid_purchase", outcome: "processed" });
      return NextResponse.json({ status: "ok", entity: "prepaid_purchase" });
    }

    // Check if this payment link belongs to a proposal (main payment)
    const { data: proposal } = await supabase
      .from("proposals")
      .select("id, proposal_number, lead_id, status, payment_status, payment_amount, payment_reference, payment_received_at")
      .eq("razorpay_payment_link_id", paymentLinkId)
      .maybeSingle();

    if (proposal && proposal.payment_status !== "paid") {
      const now = new Date().toISOString();
      // A superseded or withdrawn proposal still records the money, but must not be revived.
      const revive = proposal.status !== "superseded" && proposal.status !== "withdrawn";
      const proposalUpdate = {
        payment_status: "paid",
        ...(revive ? { status: "accepted", accepted_at: now } : {}),
        payment_received_at: now,
        payment_amount: amountPaid,
        payment_reference: razorpayPaymentId || paymentLinkId,
      };
      await supabase
        .from("proposals")
        .update(proposalUpdate)
        .eq("id", proposal.id);

      logAudit(supabase, {
        entityType: "proposal",
        entityId: proposal.id,
        action: "update",
        performedBy: "system",
        changes: diffChanges(proposal, proposalUpdate),
      }).catch(() => {});

      logWebhookReceipt(supabase, { event, razorpay_payment_id: razorpayPaymentId, razorpay_payment_link_id: paymentLinkId, entity: "proposal", outcome: "processed" });
      return NextResponse.json({ status: "ok", entity: "proposal" });
    }

    // Staged deposit: a payment on one of a proposal's part links, or a late
    // payment on its original full-deposit link once parts exist. Only that part
    // is marked paid; the proposal's deposit flips to paid when the parts add up.
    // A proposal with no parts is not matched here and takes the path below.
    const { data: partPayment, error: partError } = await supabase.rpc("record_deposit_payment_for_link", {
      p_link_id: paymentLinkId,
      p_payment_id: razorpayPaymentId,
      p_amount: amountPaid,
    });
    // PGRST202 = function not deployed in this database yet; anything else is a
    // real failure and must not fall through to "unmatched" — return 500 so
    // Razorpay retries instead of the payment going unrecorded.
    if (partError && partError.code !== "PGRST202") {
      console.error("[webhook] deposit part recording failed:", partError.message);
      logWebhookReceipt(supabase, { event, razorpay_payment_id: razorpayPaymentId, razorpay_payment_link_id: paymentLinkId, entity: "proposal_deposit_part", outcome: "error", outcome_detail: partError.message });
      return NextResponse.json({ error: "Failed to record deposit part" }, { status: 500 });
    }
    if (partPayment?.matched) {
      if (partPayment.success && !partPayment.already_paid) {
        logAudit(supabase, {
          entityType: "proposal",
          entityId: partPayment.proposal_id,
          action: "update",
          performedBy: "system",
          changes: {
            deposit_part_paid: { old: null, new: { amount: amountPaid, reference: razorpayPaymentId, ...(partPayment.via_original_link ? { via_original_link: true } : {}) } },
            deposit_total_paid: { old: null, new: partPayment.paid },
            ...(partPayment.accepted_now ? { status: { old: partPayment.proposal_status_before, new: "accepted" } } : {}),
            ...(partPayment.complete ? { deposit_complete: { old: false, new: true } } : {}),
          },
        }).catch(() => {});
      }
      // Last part in: a contract activated while the deposit was part-paid now holds the full deposit.
      if (partPayment.success && !partPayment.already_paid && partPayment.complete) {
        await syncContractDepositFromParts(supabase, partPayment.proposal_id).catch((e) =>
          console.error("[webhook] contract deposit sync failed:", e instanceof Error ? e.message : e));
      }
      // Receipt with the running breakup — once per part (a repeat delivery is already_paid).
      if (partPayment.success && !partPayment.already_paid && partPayment.instalment_id) {
        await sendPartEmail(supabase, { instalmentId: partPayment.instalment_id, kind: "received" }).catch((e) =>
          console.error("[webhook] deposit part receipt email failed:", e instanceof Error ? e.message : e));
      }
      logWebhookReceipt(supabase, { event, razorpay_payment_id: razorpayPaymentId, razorpay_payment_link_id: paymentLinkId, entity: "proposal_deposit_part", outcome: partPayment.success ? "processed" : "error", outcome_detail: partPayment.success ? null : partPayment.error });
      return NextResponse.json({ status: "ok", entity: "proposal_deposit_part" });
    }

    // Check if this payment link belongs to a proposal security deposit
    const { data: depositProposal } = await supabase
      .from("proposals")
      .select("id, proposal_number, status, deposit_payment_status, deposit_payment_amount, deposit_payment_reference, deposit_payment_received_at, deposit_payment_medium")
      .eq("deposit_razorpay_link_id", paymentLinkId)
      .maybeSingle();

    if (depositProposal && depositProposal.deposit_payment_status !== "paid") {
      const now = new Date().toISOString();
      /**
       * Record the money always; auto-accept only a proposal that is still
       * alive.
       *
       * A deposit link stays payable at Razorpay until someone cancels it,
       * and until this PR nothing could. So a link issued against a proposal
       * that was later rejected could still be paid — and this handler would
       * have flipped that rejected proposal to 'accepted', resurrecting a
       * dead deal on the strength of a stale link. One such proposal existed
       * with a live ₹33,000 link on it.
       *
       * The money is real either way and must be recorded. What must not
       * happen silently is the status change; a rejected proposal that
       * receives a deposit is something a human needs to look at.
       */
      const resurrects = ["rejected", "expired", "superseded", "withdrawn"].includes(depositProposal.status);
      if (resurrects) {
        console.warn(
          `[webhook] deposit paid on ${depositProposal.status} proposal ${depositProposal.proposal_number} — ` +
          `recording the payment but leaving its status alone`,
        );
      }
      // Mark deposit as paid, and auto-accept only if it isn't a dead deal.
      const depositUpdate = {
        deposit_payment_status: "paid",
        deposit_payment_received_at: now,
        deposit_payment_amount: amountPaid,
        deposit_payment_reference: razorpayPaymentId || paymentLinkId,
        // Stamped here because the Tally Inbox shows this column to tell
        // accounts how the money arrived. Omitting it left every
        // link-paid deposit in the inbox with a blank medium, while
        // manually recorded ones (which set it in
        // /api/proposals/[id]/deposit-payment) read correctly — so the
        // cleanest path produced the least legible inbox row.
        deposit_payment_medium: "razorpay",
        ...(resurrects ? {} : { status: "accepted", accepted_at: now }),
      };
      await supabase
        .from("proposals")
        .update(depositUpdate)
        .eq("id", depositProposal.id);

      logAudit(supabase, {
        entityType: "proposal",
        entityId: depositProposal.id,
        action: "update",
        performedBy: "system",
        changes: diffChanges(depositProposal, depositUpdate),
      }).catch(() => {});

      logWebhookReceipt(supabase, { event, razorpay_payment_id: razorpayPaymentId, razorpay_payment_link_id: paymentLinkId, entity: "proposal_deposit", outcome: "processed" });
      return NextResponse.json({ status: "ok", entity: "proposal_deposit" });
    }

    // Check if this payment link belongs to a contract deposit top-up.
    // mark_deposit_topup_paid is idempotent (only acts on status='pending'),
    // and also handles the atomic deposit_shortfall decrement if this
    // top-up was collecting a renewal-escalation shortfall.
    const { data: topupResult } = await supabase.rpc("mark_deposit_topup_paid", {
      p_razorpay_payment_link_id: paymentLinkId,
      p_razorpay_payment_id: razorpayPaymentId,
    });
    const topupOutcome = topupResult?.[0];
    if (topupOutcome?.success) {
      logWebhookReceipt(supabase, { event, razorpay_payment_id: razorpayPaymentId, razorpay_payment_link_id: paymentLinkId, entity: "deposit_topup", outcome: "processed" });
      return NextResponse.json({ status: "ok", entity: "deposit_topup" });
    }
    if (topupOutcome?.topup_id) {
      // Matched a top-up row but it wasn't 'pending' — a duplicate webhook
      // delivery for an already-processed top-up. Acknowledge, don't fall
      // through to the other entity checks below (none of them will match).
      logWebhookReceipt(supabase, { event, razorpay_payment_id: razorpayPaymentId, razorpay_payment_link_id: paymentLinkId, entity: "deposit_topup", outcome: "ignored", outcome_detail: topupOutcome.error });
      return NextResponse.json({ status: "ok", entity: "deposit_topup", reason: topupOutcome.error });
    }

    // Check if this payment link belongs to a billing statement (invoice)
    const { data: billingStatement } = await supabase
      .from("billing_statements")
      .select("id, total_amount, payment_status, voided_at, booking_id, created_via")
      .eq("razorpay_payment_link_id", paymentLinkId)
      .maybeSingle();

    // A voided statement is no longer a receivable. Its Razorpay link is
    // cancelled at void time, but a payment already in flight (or a link the
    // cancel call failed on) must not be booked against a cancelled invoice —
    // that would resurrect it in AR and mis-state the month. Record the receipt
    // for reconciliation and let accounts handle it as an unallocated payment.
    if (billingStatement?.voided_at) {
      logWebhookReceipt(supabase, {
        event,
        razorpay_payment_id: razorpayPaymentId,
        razorpay_payment_link_id: paymentLinkId,
        entity: "billing_statement",
        outcome: "ignored",
        outcome_detail: `Statement ${billingStatement.id} is voided — payment not recorded`,
      });
      return NextResponse.json({ status: "ok", entity: "billing_statement", ignored: "voided" });
    }

    // A booking's PI shares the booking's payment link. Its payment is recorded
    // on the booking below (which then settles the statement), so it must not be
    // taken here: this branch would return before the booking ever saw the
    // payment, and would queue a second Tally handoff for the same booking.
    const isBookingPiStatement = !!billingStatement?.booking_id && billingStatement.created_via === "booking_pi";

    // Money arriving for an invoice already settled (say by a bank receipt, with
    // the link not yet cancelled) must be visible to accounts, not dropped.
    if (billingStatement && !isBookingPiStatement && billingStatement.payment_status === "paid" && razorpayPaymentId) {
      const { data: known } = await supabase
        .from("billing_payments")
        .select("id")
        .eq("razorpay_payment_id", razorpayPaymentId)
        .limit(1);
      if (!known?.length) {
        const detail = `Statement ${billingStatement.id} is already paid — ₹${amountPaid} received through its link needs refunding or allocating`;
        console.error(`[razorpay webhook] ${detail}`);
        logWebhookReceipt(supabase, {
          event,
          razorpay_payment_id: razorpayPaymentId,
          razorpay_payment_link_id: paymentLinkId,
          entity: "billing_statement",
          outcome: "ignored",
          outcome_detail: detail,
        });
        void logAudit(supabase, {
          entityType: "billing_statement",
          entityId: billingStatement.id,
          action: "update",
          performedBy: "system:razorpay-webhook",
          changes: { payment_on_settled_invoice: { old: null, new: `₹${amountPaid} · ${razorpayPaymentId}` } },
        });
        return NextResponse.json({ status: "ok", entity: "billing_statement", ignored: "already_paid" });
      }
    }

    if (billingStatement && !isBookingPiStatement && billingStatement.payment_status !== "paid") {
      // Record payment
      const { data: insertedPayment } = await supabase
        .from("billing_payments")
        .insert({
          billing_statement_id: billingStatement.id,
          amount: amountPaid,
          payment_date: new Date().toISOString().slice(0, 10),
          payment_mode: "razorpay",
          payment_reference: razorpayPaymentId || paymentLinkId,
          razorpay_payment_id: razorpayPaymentId,
        })
        .select("id")
        .single();

      // Handoff v2: when the flag is on, the legacy bridge-writer path and
      // the CRM-side GST auto-gen are both bypassed. The new flow routes the
      // statement to the accounts inbox via handoff_state instead. Legacy
      // path stays for v1 contracts and during the migration window.
      const v2Enabled = await isHandoffV2Enabled(supabase);

      if (!v2Enabled) {
        // Reverse-sync to Tally as a receipt voucher (no-op unless this statement's
        // GST invoice was issued by Tally and sync is active). Fire-and-forget.
        void enqueueTallyReceiptVoucher(billingStatement.id, {
          paymentId: insertedPayment?.id || (razorpayPaymentId as string) || paymentLinkId,
          amount: amountPaid,
          date: new Date().toISOString().slice(0, 10),
          mode: "razorpay",
          reference: razorpayPaymentId || paymentLinkId,
        });
      }

      // Check if fully paid. TDS counts toward settlement (a prior manual
      // payment may carry a TDS deduction), and the statement settles on the
      // whole-rupee amount — same definition as the manual payment route.
      const { data: allPayments } = await supabase
        .from("billing_payments")
        .select("amount, tds_amount")
        .eq("billing_statement_id", billingStatement.id);

      const settlement = computeSettlement(billingStatement.total_amount, allPayments);
      // A payment just landed, so anything short of "paid" is "partially_paid".
      const newStatus = settlement.paymentStatus === "paid" ? "paid" : "partially_paid";

      await supabase
        .from("billing_statements")
        .update({ payment_status: newStatus })
        .eq("id", billingStatement.id);

      if (newStatus === "paid") {
        if (v2Enabled) {
          // v2: set handoff_state based on billing_mode. Accounts handles the
          // GST issuance / receipt recording from the inbox. No CRM-side gen,
          // no bridge writer.
          await handleStatementPaid(supabase, billingStatement.id, "razorpay_payment_link_paid");
        } else {
          // Legacy: auto-generate GST invoice when fully paid online.
          try {
            const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "https://twv-crm.vercel.app").trim();
            fetch(`${appUrl}/api/billing-statements/${billingStatement.id}/generate-gst-invoice`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-internal-secret": process.env.CRON_SECRET || "",
              },
              body: JSON.stringify({ skipAuth: true }),
            }).catch((err) => console.error("[webhook] GST invoice generation failed:", err));
          } catch (err) {
            console.error("[webhook] Could not trigger GST invoice generation:", err);
          }
        }
      }

      // If this billing statement is linked to a VO case, complete the renewal
      if (newStatus === "paid") {
        const { data: stmtFull } = await supabase
          .from("billing_statements")
          .select("case_id, statement_type")
          .eq("id", billingStatement.id)
          .single();

        // A paid case invoice moves its case to Paid; the link payment used to
        // settle the statement without telling the case.
        await advanceCaseForPaidStatement(supabase, stmtFull);

        if (stmtFull?.case_id && stmtFull.statement_type === "vo_renewal") {
          // Awaited: a fire-and-forget promise can be cut off when the
          // function returns, leaving a paid renewal unrenewed.
          try {
            await handleRenewalPayment({
              adminSupabase: supabase,
              statementId: billingStatement.id,
              razorpayPaymentId: razorpayPaymentId || "",
              razorpayLinkId: paymentLinkId,
            });
          } catch (err) {
            console.error("[webhook] VO renewal completion failed:", err);
          }
        }
      }

      // If this statement is a renewal pro-rata, mark the contract as paid
      if (newStatus === "paid") {
        const { data: prorataContract } = await supabase
          .from("contracts")
          .select("id")
          .eq("prorata_billing_statement_id", billingStatement.id)
          .maybeSingle();
        if (prorataContract) {
          await supabase
            .from("contracts")
            .update({ prorata_payment_status: "paid" })
            .eq("id", prorataContract.id);
        }
      }

      logWebhookReceipt(supabase, { event, razorpay_payment_id: razorpayPaymentId, razorpay_payment_link_id: paymentLinkId, entity: "billing_statement", outcome: "processed", outcome_detail: newStatus });
      return NextResponse.json({ status: "ok", entity: "billing_statement" });
    }

    // Check if this payment link belongs to an ad-hoc lead invoice
    // (proforma_invoices). These links are created eagerly at invoice
    // creation time (POST /api/invoices) and paid directly by the customer —
    // unlike every other entity above, nothing else in the CRM ever recorded
    // this payment, so it silently fell through to "no matching entity"
    // below and the invoice stayed "sent" forever.
    const { data: adhocInvoice } = await supabase
      .from("proforma_invoices")
      .select("id, invoice_number, status, title, items, subtotal, tax_percentage, tax_amount, total_amount, due_date, proposal_id, lead_id")
      .eq("razorpay_link_id", paymentLinkId)
      .maybeSingle();

    // A cancelled invoice's Razorpay link is best-effort cancelled at cancel
    // time, but a payment already in flight must not resurrect it — same
    // rationale as the voided billing_statement guard above.
    if (adhocInvoice?.status === "cancelled") {
      logWebhookReceipt(supabase, {
        event,
        razorpay_payment_id: razorpayPaymentId,
        razorpay_payment_link_id: paymentLinkId,
        entity: "adhoc_invoice",
        outcome: "ignored",
        outcome_detail: `Invoice ${adhocInvoice.invoice_number} is cancelled — payment not recorded`,
      });
      return NextResponse.json({ status: "ok", entity: "adhoc_invoice", ignored: "cancelled" });
    }

    // Idempotency — a retried webhook delivery for an invoice already marked
    // paid. Return here with the right entity tag rather than falling
    // through to the booking check below, which would misreport it as "no
    // matching entity" in the log.
    if (adhocInvoice?.status === "paid") {
      logWebhookReceipt(supabase, {
        event,
        razorpay_payment_id: razorpayPaymentId,
        razorpay_payment_link_id: paymentLinkId,
        entity: "adhoc_invoice",
        outcome: "ignored",
        outcome_detail: "Already paid — duplicate webhook delivery",
      });
      return NextResponse.json({ status: "ok", entity: "adhoc_invoice", reason: "Payment already recorded" });
    }

    if (adhocInvoice) {
      // Find (or defensively create) the linked billing_statements row —
      // mirrors POST /api/invoices/[id]/payment (the manual "Record payment"
      // route) so both paths settle identically and land in the same Tally
      // Inbox flow. Normally this already exists (created when the invoice
      // was emailed), but the payment link is live from creation, so a
      // customer can in principle pay before the invoice was ever sent.
      let { data: statement } = await supabase
        .from("billing_statements")
        .select("id, total_amount, payment_status")
        .eq("invoice_id", adhocInvoice.id)
        .maybeSingle();

      if (!statement) {
        const todayYmd = new Date().toISOString().slice(0, 10);
        const lineItems = ((adhocInvoice.items || []) as Array<{ description: string; quantity: number; unit_price: number; total: number }>).map((item) => ({
          description: item.description,
          qty: item.quantity,
          unit_price: item.unit_price,
          amount: item.total,
          hsn_sac_code: resolveHsnCode("ad_hoc_charges"),
        }));
        const { data: newStatement } = await supabase
          .from("billing_statements")
          .insert({
            invoice_id: adhocInvoice.id,
            contract_id: null,
            proposal_id: adhocInvoice.proposal_id ?? null,
            lead_id: adhocInvoice.lead_id ?? null,
            statement_type: "usage",
            created_via: "adhoc_invoice",
            status: "finalized",
            payment_status: "unpaid",
            handoff_state: "pi_awaiting_payment",
            period_start: todayYmd,
            period_end: todayYmd,
            subtotal: adhocInvoice.subtotal,
            fixed_amount: adhocInvoice.subtotal,
            tax_percentage: adhocInvoice.tax_percentage,
            tax_amount: adhocInvoice.tax_amount,
            total_amount: adhocInvoice.total_amount,
            due_date: (adhocInvoice.due_date as string | null) || todayYmd,
            line_items: [{ type: "usage", label: adhocInvoice.title, items: lineItems, subtotal: adhocInvoice.subtotal }],
          })
          .select("id, total_amount, payment_status")
          .single();
        statement = newStatement;
      }

      if (statement) {
        await supabase.from("billing_payments").insert({
          billing_statement_id: statement.id,
          amount: amountPaid,
          payment_date: new Date().toISOString().slice(0, 10),
          payment_mode: "razorpay",
          payment_reference: razorpayPaymentId || paymentLinkId,
          razorpay_payment_id: razorpayPaymentId,
        });

        // Reverse-sync to Tally as a receipt voucher, same as the
        // billing_statement branch above — no-op unless this statement's
        // GST invoice was issued by Tally and sync is active.
        const v2Enabled = await isHandoffV2Enabled(supabase);
        if (!v2Enabled) {
          void enqueueTallyReceiptVoucher(statement.id, {
            paymentId: razorpayPaymentId || paymentLinkId,
            amount: amountPaid,
            date: new Date().toISOString().slice(0, 10),
            mode: "razorpay",
            reference: razorpayPaymentId || paymentLinkId,
          });
        }

        // Shared settlement tail — persists payment_status and fires the
        // paid-transition chain (GST auto-gen / v2 handoff) identically to
        // every other payment-creation path.
        await finalizeBillingPayment(supabase, {
          statementId: statement.id,
          statementTotalAmount: statement.total_amount,
          previousPaymentStatus: statement.payment_status,
          reason: "razorpay_payment_link_paid",
        });
      }

      const now = new Date().toISOString();
      const invoiceUpdate = {
        status: "paid",
        paid_at: now,
        payment_reference: razorpayPaymentId || paymentLinkId,
      };
      await supabase.from("proforma_invoices").update(invoiceUpdate).eq("id", adhocInvoice.id);

      logAudit(supabase, {
        entityType: "invoice",
        entityId: adhocInvoice.id,
        action: "update",
        performedBy: "system",
        changes: diffChanges(adhocInvoice, invoiceUpdate),
      }).catch(() => {});

      logWebhookReceipt(supabase, { event, razorpay_payment_id: razorpayPaymentId, razorpay_payment_link_id: paymentLinkId, entity: "adhoc_invoice", outcome: "processed" });
      return NextResponse.json({ status: "ok", entity: "adhoc_invoice" });
    }

    // Find the booking by razorpay_payment_link_id
    const { data: booking } = await supabase
      .from("bookings")
      .select("id, total_amount, total_amount_with_gst")
      .eq("razorpay_payment_link_id", paymentLinkId)
      .single();

    if (!booking) {
      logWebhookReceipt(supabase, { event, razorpay_payment_id: razorpayPaymentId, razorpay_payment_link_id: paymentLinkId, outcome: "ignored", outcome_detail: "No matching entity for payment link" });
      return NextResponse.json({ status: "ignored", reason: "No matching entity for payment link" });
    }

    // Check if we already recorded this payment (idempotency)
    if (razorpayPaymentId) {
      const { data: existing } = await supabase
        .from("booking_payments")
        .select("id")
        .eq("razorpay_payment_id", razorpayPaymentId)
        .maybeSingle();

      if (existing) {
        return NextResponse.json({ status: "ok", reason: "Payment already recorded" });
      }
    }

    // Create a verified payment record
    await supabase
      .from("booking_payments")
      .insert({
        booking_id: booking.id,
        amount: amountPaid,
        payment_mode: "razorpay",
        status: "verified",
        razorpay_payment_id: razorpayPaymentId,
        payment_reference: razorpayPaymentId || paymentLinkId,
      });

    // Check if booking is now fully paid
    const { data: verifiedPayments } = await supabase
      .from("booking_payments")
      .select("amount")
      .eq("booking_id", booking.id)
      .eq("status", "verified");

    const totalPaid = (verifiedPayments || []).reduce((sum, p) => sum + Number(p.amount), 0);

    // Settles against the GST-inclusive total, the figure the link was created
    // for, with the same tolerance as every other booking payment path.
    const bookingTotal = Number(booking.total_amount_with_gst) || Number(booking.total_amount);
    if (totalPaid >= bookingTotal - bookingPaymentTolerance(bookingTotal)) {
      await supabase
        .from("bookings")
        .update({ payment_status: "paid", payment_mode: "razorpay" })
        .eq("id", booking.id);
      // A booking paid by link after checkout would otherwise never reach the
      // Tally Inbox: the task is only created at checkout and on verification.
      // The helper checks the booking is checked out and paid, and is idempotent.
      await maybeCreateBookingGstTask(supabase, booking.id);
    }
    // Close or part-settle the PI's Receivables statement, if the booking has one.
    await syncBookingPiStatement(supabase, booking.id);

    logWebhookReceipt(supabase, { event, razorpay_payment_id: razorpayPaymentId, razorpay_payment_link_id: paymentLinkId, entity: "booking", outcome: "processed" });
    return NextResponse.json({ status: "ok" });
  }

  // Other events — acknowledge but don't process
  logWebhookReceipt(supabase, { event, outcome: "ignored", outcome_detail: "Unhandled event type" });
  return NextResponse.json({ status: "ok", event });
}
