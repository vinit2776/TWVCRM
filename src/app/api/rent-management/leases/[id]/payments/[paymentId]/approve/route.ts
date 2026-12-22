import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";

// Admin-only: moves payment from pending/on_hold → approved.
// Approved payments surface in Acc Payables > Rent tab for accounts to process the transfer.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; paymentId: string }> }
) {
  const { paymentId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || dbUser.role !== "admin")
    return NextResponse.json({ error: "Only admin can approve payments" }, { status: 403 });

  await request.json().catch(() => ({})); // consume body safely

  const { data: payment } = await supabase
    .from("lease_payments")
    .select("status")
    .eq("id", paymentId)
    .single();

  if (!payment) return NextResponse.json({ error: "Payment not found" }, { status: 404 });
  if (payment.status === "paid")     return NextResponse.json({ error: "Payment already paid" },     { status: 409 });
  if (payment.status === "approved") return NextResponse.json({ error: "Payment already approved" }, { status: 409 });
  if (payment.status === "cancelled") return NextResponse.json({ error: "Payment was cancelled; add the month again from the lease page" }, { status: 409 });

  const { data, error } = await supabase
    .from("lease_payments")
    .update({
      status: "approved",
      admin_approved_by: dbUser.id,
      admin_approved_at: new Date().toISOString(),
      on_hold_reason: null,
    })
    .eq("id", paymentId)
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  logAudit(supabase, {
    entityType: "lease_payment",
    entityId: paymentId,
    action: "update",
    performedBy: dbUser.id,
    changes: { status: { old: payment.status, new: "approved" } },
  });
  return NextResponse.json({ data });
}
