import { roundToRupee } from "@/lib/booking-payment-rules";
import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { syncBookingPiStatement } from "@/lib/booking-pi-statement-server";
import { maybeCreateBookingGstTask } from "@/lib/booking-gst-task";
import { paymentStatusForTotal, postCheckoutExtrasAllowed } from "@/lib/booking-extras";
import { logAudit } from "@/lib/audit";

/**
 * DELETE /api/bookings/[id]/addons/[addonId]
 * Removes an add-on and recomputes the booking's total_amount_with_gst.
 */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; addonId: string }> }
) {
  const { id, addonId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase
    .from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 401 });

  const { data: booking } = await supabase
    .from("bookings")
    .select("id, total_amount, gst_amount, total_amount_with_gst, status, payment_status, customer_type, contract_id, booking_aggregator_id")
    .eq("id", id).single();
  if (!booking) return NextResponse.json({ error: "Booking not found" }, { status: 404 });

  // Same lock as the POST. The exception is an extra added after checkout on a walk-in or
  // guest booking, which can be taken off again (e.g. entered by mistake) until a GST
  // invoice has claimed it.
  const postCheckout = postCheckoutExtrasAllowed(booking);
  if (["cancelled", "checked_out", "no_show"].includes(booking.status) && !postCheckout) {
    return NextResponse.json(
      { error: `Cannot remove charges from a ${booking.status} booking` },
      { status: 400 }
    );
  }
  const attendeePays = !!booking.booking_aggregator_id && booking.status === "checked_in";
  if (attendeePays) {
    // A charge can come off unless its money has already been taken.
    const { data: others } = await supabase
      .from("booking_addons").select("total_with_gst").eq("booking_id", id).neq("id", addonId);
    const { data: taken } = await supabase
      .from("booking_payments").select("amount, status, payment_mode, payer").eq("booking_id", id);
    const claimed = (taken || [])
      .filter((p) => (p.payer ?? "customer") === "customer" && (p.status === "verified" || (p.status === "pending" && p.payment_mode === "upi")))
      .reduce((s, p) => s + Number(p.amount), 0);
    const left = (others || []).reduce((s, r) => s + Number(r.total_with_gst), 0);
    if (claimed > left + 0.5) {
      return NextResponse.json({ error: "Cannot remove this charge — its money has already been collected." }, { status: 400 });
    }
  } else if (!postCheckout) {
    if (booking.payment_status === "paid") {
      return NextResponse.json(
        { error: "Cannot remove charges — payment has already been collected. Issue a refund or waive separately." },
        { status: 400 }
      );
    }
    const { data: paidPayments } = await supabase
      .from("booking_payments")
      .select("id")
      .eq("booking_id", id)
      .eq("status", "verified")
      .limit(1);
    if (paidPayments && paidPayments.length > 0) {
      return NextResponse.json(
        { error: "Cannot remove charges — verified payments exist for this booking" },
        { status: 400 }
      );
    }
  }

  const { data: addon } = await supabase
    .from("booking_addons").select("*").eq("id", addonId).eq("booking_id", id).single();
  if (!addon) return NextResponse.json({ error: "Add-on not found" }, { status: 404 });
  if (postCheckout && (!addon.added_after_checkout || addon.gst_task_id)) {
    return NextResponse.json(
      { error: addon.gst_task_id ? "This charge is already on a GST invoice, so it can't be removed. Waive or refund it separately." : "Only a charge added after checkout can be removed now." },
      { status: 400 },
    );
  }

  const { error } = await supabase
    .from("booking_addons").delete().eq("id", addonId).eq("booking_id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Recompute total
  const { data: remaining } = await supabase
    .from("booking_addons")
    .select("total_with_gst")
    .eq("booking_id", id);
  const sum = (remaining || []).reduce(
    (a: number, r: { total_with_gst: number }) => a + Number(r.total_with_gst), 0
  );
  await supabase.from("bookings").update({
    total_amount_with_gst: roundToRupee(
      Number(booking.total_amount) + Number(booking.gst_amount) + sum
    ),
  }).eq("id", id);
  // Keep the PI's Receivables statement at the booking's new total.
  const admin = createAdminClient();
  await syncBookingPiStatement(admin, id);
  let overpaid = 0;
  if (postCheckout) {
    // Taking the extra off may leave the booking fully paid again, or paid beyond its total.
    const total = roundToRupee(Number(booking.total_amount) + Number(booking.gst_amount) + sum);
    const { data: payments } = await admin
      .from("booking_payments").select("amount").eq("booking_id", id).eq("status", "verified");
    const paid = (payments || []).reduce((s: number, p: { amount: number | string }) => s + Number(p.amount), 0);
    if (booking.payment_status === "pending" && paid > 0 && paymentStatusForTotal(total, paid) === "paid") {
      await admin.from("bookings").update({ payment_status: "paid" }).eq("id", id).eq("payment_status", "pending");
      await maybeCreateBookingGstTask(admin, id);
    }
    overpaid = Math.max(0, Math.round((paid - total) * 100) / 100);
  }

  logAudit(supabase, {
    entityType: "booking_addon", entityId: addonId, action: "delete",
    performedBy: dbUser.id, changes: { record: { old: addon, new: null } },
  });

  // A paid extra can come off, but the money stays: say so, so it is refunded or kept on purpose.
  return NextResponse.json({
    success: true,
    ...(overpaid >= 1 ? { overpaid, warning: `₹${overpaid.toLocaleString("en-IN")} was collected beyond the new total. Refund it by hand or keep it as credit.` } : {}),
  });
}
