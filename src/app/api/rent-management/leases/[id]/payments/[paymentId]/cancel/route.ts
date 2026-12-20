import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";

// Admin-only: cancels ("dismisses for good") a pending or on-hold rent month.
// The row stays as history; the month can be added again from the lease page
// (Add Payment Entry), which the partial unique index (00831) allows.
const CANCELLABLE = ["pending", "on_hold"] as const;

const cancelSchema = z.object({
  reason: z.string().trim().min(1, "Reason required"),
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; paymentId: string }> }
) {
  const { id, paymentId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || dbUser.role !== "admin")
    return NextResponse.json({ error: "Only admin can cancel a rent payment" }, { status: 403 });

  const body = await request.json().catch(() => ({}));
  const parsed = cancelSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });

  const { data: payment } = await supabase
    .from("lease_payments")
    .select("status")
    .eq("id", paymentId)
    .eq("lease_id", id)
    .single();

  if (!payment) return NextResponse.json({ error: "Payment not found" }, { status: 404 });
  if (!(CANCELLABLE as readonly string[]).includes(payment.status))
    return NextResponse.json({ error: "Only a pending or on-hold payment can be cancelled" }, { status: 409 });

  // Compare-and-set on status, so a payment approved in the meantime is not cancelled.
  const { data, error } = await supabase
    .from("lease_payments")
    .update({
      status: "cancelled",
      cancelled_reason: parsed.data.reason,
      cancelled_by: dbUser.id,
      cancelled_at: new Date().toISOString(),
    })
    .eq("id", paymentId)
    .eq("status", payment.status)
    .select()
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Payment changed in the meantime; reload and try again" }, { status: 409 });

  logAudit(supabase, {
    entityType: "lease_payment",
    entityId: paymentId,
    action: "update",
    performedBy: dbUser.id,
    changes: { status: { old: payment.status, new: "cancelled" }, cancelled_reason: { old: null, new: parsed.data.reason } },
  });
  return NextResponse.json({ data });
}
