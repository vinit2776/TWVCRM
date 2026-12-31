import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { settleBookingPayment } from "@/lib/booking-payment-server";
import { logAudit } from "@/lib/audit";
import { rpcError } from "@/lib/petty-cash-slips-server";

// PATCH — verify or reject a payment (UPI screenshot verification).
// The same settle step backs the Tally Inbox "To verify" card, so both entry
// points close the report thread and apply the over-credit guard identically.
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase
    .from("users")
    .select("id, role, full_name")
    .eq("auth_id", user.id)
    .single();

  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 401 });

  // A reported manual payment is only marked paid once accounts (or an admin)
  // have seen it in the bank. Online payments via the link never come here:
  // the Razorpay webhook marks those paid on its own.
  if (!["admin", "accounts"].includes(dbUser.role)) {
    return NextResponse.json({ error: "Only admin or accounts can confirm a payment" }, { status: 403 });
  }

  const body = await request.json();

  // "I received this cash": also puts it in the petty cash box (00855).
  if (body.action === "confirm_handover") {
    const admin = createAdminClient();
    const { error } = await admin.rpc("pc_handover_confirm", { p_payment_id: id, p_user: dbUser.id, p_notes: null });
    if (error) return rpcError(error.message);
    logAudit(supabase, { entityType: "booking_payment", entityId: id, action: "update", performedBy: dbUser.id,
      changes: { cash_handover_status: { old: "pending_handover", new: "handed_over" } } });
    return NextResponse.json({ success: true });
  }
  const { status, verification_notes } = body;

  if (!status || !["verified", "rejected"].includes(status)) {
    return NextResponse.json({ error: "Status must be 'verified' or 'rejected'" }, { status: 400 });
  }

  const result = await settleBookingPayment(createAdminClient(), {
    paymentId: id,
    outcome: status,
    notes: typeof verification_notes === "string" ? verification_notes : null,
    reviewer: dbUser as { id: string; role: string; full_name: string },
  });

  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ data: result.payment });
}
