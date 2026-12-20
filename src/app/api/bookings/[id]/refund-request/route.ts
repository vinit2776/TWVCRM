/**
 * POST /api/bookings/[id]/refund-request
 *
 * Raise a cancellation refund again after the earlier request was rejected.
 * The cancel route is the only other place a refund_requests row is created,
 * and it runs once, so without this a rejected refund could never be asked
 * for again.
 *
 * Who: the people who can cancel the booking — admin, manager, or the person
 * who created it (same rule as POST /api/bookings/[id]/cancel).
 * When: the booking is cancelled and has no live request (pending approval or
 * approved). Amount: at most what was collected, less anything already
 * refunded.
 *
 * gst_invoice_required: rejecting a refund flips it on (payment kept → GST
 * invoice). Raising again turns it back off, so finance doesn't invoice money
 * that may yet be refunded; rejecting again turns it back on. If finance had
 * already issued the invoice and cleared the flag, it is already off and
 * nothing changes here (a refund then needs a credit note, as today).
 *
 * Body: { amount: number, reason: RefundRequestReason, details?: string }
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { zodErrorResponse } from "@/lib/validations";
import { REFUND_REQUEST_REASON_LABELS } from "@/lib/constants";
import { checkRefundReraise, refundAmountError } from "@/lib/refund-reraise";

const BodySchema = z.object({
  amount: z.coerce.number().positive(),
  reason: z.string().refine((r) => r in REFUND_REQUEST_REASON_LABELS, "Pick a refund reason from the list"),
  details: z.string().trim().max(2000).optional(),
}).refine((b) => b.reason !== "other" || !!b.details, {
  message: "Details are required when the reason is Other",
  path: ["details"],
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase
    .from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 401 });

  const parsed = BodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });
  const { amount, reason, details } = parsed.data;

  const { data: booking } = await supabase
    .from("bookings")
    .select("id, booking_number, status, created_by, gst_invoice_required")
    .eq("id", id)
    .single();
  if (!booking) return NextResponse.json({ error: "Booking not found" }, { status: 404 });

  const canManage = ["admin", "manager"].includes(dbUser.role);
  if (!canManage && booking.created_by !== dbUser.id) {
    return NextResponse.json(
      { error: "Only an admin, a manager or the person who created this booking can raise its refund" },
      { status: 403 }
    );
  }

  const [{ data: payments }, { data: requests }] = await Promise.all([
    supabase.from("booking_payments").select("amount").eq("booking_id", id).eq("status", "verified"),
    supabase.from("refund_requests").select("status, amount_requested").eq("booking_id", id),
  ]);
  const collected = (payments || []).reduce((s, p) => s + Number(p.amount), 0);

  const check = checkRefundReraise({ bookingStatus: booking.status, collected, requests: requests || [] });
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });

  const amountError = refundAmountError(amount, check.refundable);
  if (amountError) return NextResponse.json({ error: amountError }, { status: 400 });

  const { data: rr, error } = await supabase
    .from("refund_requests")
    .insert({
      booking_id: id,
      amount_requested: amount,
      reason,
      details: details || null,
      status: "pending_approval",
      requested_by: dbUser.id,
    })
    .select("*")
    .single();
  if (error || !rr) {
    return NextResponse.json({ error: error?.message ?? "Could not raise the refund" }, { status: 500 });
  }

  if (booking.gst_invoice_required) {
    const { error: flagErr } = await supabase
      .from("bookings")
      .update({ gst_invoice_required: false })
      .eq("id", id);
    if (flagErr) console.error("[refund-request] clearing gst_invoice_required failed:", flagErr.message);
  }

  logAudit(supabase, {
    entityType: "refund_request",
    entityId: rr.id,
    action: "create",
    performedBy: dbUser.id,
    changes: {
      status: { old: null, new: "pending_approval" },
      amount_requested: { old: null, new: amount },
      reason: { old: null, new: reason },
      raised_again: { old: null, new: true },
    },
  });
  if (booking.gst_invoice_required) {
    logAudit(supabase, {
      entityType: "booking",
      entityId: id,
      action: "update",
      performedBy: dbUser.id,
      changes: {
        gst_invoice_required: { old: true, new: false },
        reason: { old: null, new: `Refund raised again (#${rr.id})` },
      },
    });
  }

  return NextResponse.json({ data: rr }, { status: 201 });
}
