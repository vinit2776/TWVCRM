import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";

const HOLDABLE = ["pending", "overdue"] as const;

const holdSchema = z.object({
  reason: z.string().min(1, "Reason required"),
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; paymentId: string }> }
) {
  const { paymentId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !["admin", "accounts"].includes(dbUser.role))
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = await request.json();
  const parsed = holdSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });

  // Only a payment still awaiting approval can be paused; never one already
  // approved, paid or cancelled.
  const { data: payment } = await supabase
    .from("lease_payments")
    .select("status")
    .eq("id", paymentId)
    .single();
  if (!payment) return NextResponse.json({ error: "Payment not found" }, { status: 404 });
  if (!(HOLDABLE as readonly string[]).includes(payment.status))
    return NextResponse.json({ error: "Only a pending or overdue payment can be put on hold" }, { status: 409 });

  const { data, error } = await supabase
    .from("lease_payments")
    .update({ status: "on_hold", on_hold_reason: parsed.data.reason })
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
    changes: { status: { old: payment.status, new: "on_hold" } },
  });
  return NextResponse.json({ data });
}
