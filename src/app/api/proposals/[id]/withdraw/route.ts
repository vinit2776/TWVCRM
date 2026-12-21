import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { notifyRoles } from "@/lib/notify-roles";
import { cancelStatementPaymentLink } from "@/lib/razorpay-cancel-link";
import {
  canWithdrawProposal, moneyReceived, withdrawBlockedReason, FINAL_PROPOSAL_STATUSES,
} from "@/lib/proposal-withdraw";

const schema = z.object({
  reason: z.string().trim().min(10, "Give a reason (at least 10 characters)").max(500),
});

/**
 * POST /api/proposals/[id]/withdraw
 *
 * Withdraws the offer for good: marks the proposal withdrawn, cancels every
 * payment link on it (deposit, open deposit parts, first-month proforma),
 * voids an unpaid first-month proforma, and flags any money already received
 * for refund. It cannot be undone; a new proposal is made if needed.
 *
 * Refused while a contract made from it is live or still a draft.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: actor } = await supabase.from("users").select("id, role").eq("auth_id", user.id).maybeSingle();
  if (!actor || !canWithdrawProposal(actor.role)) {
    return NextResponse.json({ error: "Only an admin, manager or sales rep can withdraw a proposal" }, { status: 403 });
  }

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid request" }, { status: 400 });
  }
  const reason = parsed.data.reason;

  const admin = createAdminClient();
  const { data: proposal } = await admin
    .from("proposals")
    .select(`id, proposal_number, status, lead_id,
      deposit_payment_status, deposit_payment_amount, deposit_razorpay_link_id, deposit_razorpay_link_url, deposit_link_cancelled_at,
      payment_status, payment_amount, razorpay_payment_link_id`)
    .eq("id", id)
    .maybeSingle();
  if (!proposal) return NextResponse.json({ error: "Proposal not found" }, { status: 404 });

  const { data: contracts } = await admin
    .from("contracts").select("contract_number, status").eq("proposal_id", id);
  const blocked = withdrawBlockedReason({ status: proposal.status as string, contracts: contracts ?? [] });
  if (blocked) return NextResponse.json({ error: blocked }, { status: 409 });

  const { data: parts } = await admin
    .from("proposal_deposit_instalments")
    .select("id, status, amount, paid_amount, razorpay_link_id")
    .eq("proposal_id", id)
    .in("status", ["paid", "requested"]);
  const partsPaid = (parts ?? [])
    .filter((p) => p.status === "paid")
    .reduce((s, p) => s + Number(p.paid_amount ?? p.amount ?? 0), 0);
  const openParts = (parts ?? []).filter((p) => p.status === "requested");

  const { data: piStatement } = await admin
    .from("billing_statements")
    .select("id, razorpay_payment_link_id, notes")
    .eq("proposal_id", id)
    .eq("created_via", "proposal_pi")
    .neq("status", "voided")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  let piPaid = 0;
  if (piStatement) {
    const { data: pays } = await admin
      .from("billing_payments").select("amount").eq("billing_statement_id", piStatement.id);
    piPaid = (pays ?? []).reduce((s, p) => s + Number(p.amount || 0), 0);
  }

  const refundDue = moneyReceived({
    deposit_payment_status: proposal.deposit_payment_status as string | null,
    deposit_payment_amount: proposal.deposit_payment_amount as number | null,
    deposit_parts_paid: partsPaid,
    payment_status: proposal.payment_status as string | null,
    payment_amount: proposal.payment_amount as number | null,
    first_invoice_paid: piPaid,
  });

  const now = new Date().toISOString();
  const depositLinkLive =
    proposal.deposit_payment_status !== "paid" &&
    !proposal.deposit_link_cancelled_at &&
    !!(proposal.deposit_razorpay_link_id || proposal.deposit_razorpay_link_url);

  // The status filter makes a double click, or two people withdrawing at once,
  // land only once. Link ids stay on the row on purpose: a payment that slips
  // through before Razorpay cancels is still matched by the webhook, which
  // records it without reviving the proposal.
  const { data: updated, error: updErr } = await admin
    .from("proposals")
    .update({
      status: "withdrawn",
      withdrawn_at: now,
      withdrawn_by: actor.id,
      withdrawal_reason: reason,
      withdrawn_refund_due: refundDue,
      ...(depositLinkLive
        ? { deposit_link_cancelled_at: now, deposit_link_cancelled_by: actor.id, deposit_link_cancel_reason: `Proposal withdrawn: ${reason}` }
        : {}),
    })
    .eq("id", id)
    .not("status", "in", `(${FINAL_PROPOSAL_STATUSES.join(",")})`)
    .select("id")
    .maybeSingle();
  if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });
  if (!updated) {
    return NextResponse.json({ error: "This proposal changed while you were withdrawing it. Refresh and check." }, { status: 409 });
  }

  if (openParts.length > 0) {
    await admin
      .from("proposal_deposit_instalments")
      .update({ status: "cancelled", cancelled_at: now, cancelled_by: actor.id, cancel_reason: `Proposal withdrawn: ${reason}` })
      .in("id", openParts.map((p) => p.id))
      .eq("status", "requested");
  }

  // An unpaid first-month proforma goes with the offer. A paid one stays as the
  // record of money received; it is part of the refund due.
  const piUnpaid = !!piStatement && piPaid === 0;
  if (piStatement && piUnpaid) {
    await admin
      .from("billing_statements")
      .update({
        status: "voided",
        voided_at: now,
        voided_by: actor.id,
        void_reason: "Proposal withdrawn before payment",
        notes: [piStatement.notes, "--- VOIDED — proposal withdrawn before payment ---"].filter(Boolean).join("\n"),
      })
      .eq("id", piStatement.id);
  }

  const linkIds = [
    depositLinkLive ? (proposal.deposit_razorpay_link_id as string | null) : null,
    proposal.payment_status !== "paid" ? (proposal.razorpay_payment_link_id as string | null) : null,
    piUnpaid ? (piStatement?.razorpay_payment_link_id as string | null) : null,
    ...openParts.map((p) => p.razorpay_link_id as string | null),
  ].filter((l): l is string => !!l);
  const uniqueLinks = [...new Set(linkIds)];
  const results = await Promise.all(uniqueLinks.map((l) => cancelStatementPaymentLink(admin, l)));
  const linksFailed = uniqueLinks.filter((_, i) => !results[i]);
  if (linksFailed.length > 0) {
    console.warn(`[proposal-withdraw] ${proposal.proposal_number}: Razorpay did not cancel ${linksFailed.length} link(s)`);
  }

  if (refundDue > 0) {
    void notifyRoles(admin, ["accounts", "admin"], {
      title: `Refund due: ${proposal.proposal_number} withdrawn`,
      body: `₹${refundDue.toLocaleString("en-IN")} was received on this proposal before it was withdrawn and must be refunded.`,
      url: `/proposals/${id}`,
    }).catch((e) => console.warn("[proposal-withdraw] notify failed:", e));
  }

  void logAudit(admin, {
    entityType: "proposal",
    entityId: id,
    action: "update",
    performedBy: actor.id,
    changes: {
      action: { old: null, new: "withdrawn" },
      status: { old: proposal.status, new: "withdrawn" },
      reason: { old: null, new: reason },
      refund_due: { old: null, new: refundDue },
      links_cancelled: { old: null, new: uniqueLinks.length - linksFailed.length },
      open_parts_cancelled: { old: null, new: openParts.length },
      first_invoice_voided: { old: null, new: piUnpaid },
    },
  });

  return NextResponse.json({
    data: {
      id,
      withdrawn_at: now,
      refund_due: refundDue,
      links_cancelled: uniqueLinks.length - linksFailed.length,
      links_failed: linksFailed.length,
    },
  });
}
