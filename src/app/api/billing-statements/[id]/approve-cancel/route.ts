import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { approveRefusal } from "@/lib/invoice-cancel";
import { executePiCancel } from "@/lib/invoice-cancel-execute";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";

/**
 * POST /api/billing-statements/[id]/approve-cancel
 *
 * Second step of cancelling a CRM proforma: an admin other than the requester
 * approves, and the proforma is voided, its payment link killed and its usage
 * freed. Re-checks for payments, since one may have landed since the request.
 */
export const dynamic = "force-dynamic";

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();
  const { data: st } = await admin
    .from("billing_statements")
    .select("id, status, notes, invoice_id, razorpay_payment_link_id, statement_number, voided_at, pi_cancel_requested_at, pi_cancel_requested_by, pi_cancel_reason")
    .eq("id", id)
    .maybeSingle();
  if (!st) return NextResponse.json({ error: "Statement not found" }, { status: 404 });
  if (!st.pi_cancel_requested_at || st.voided_at) {
    return NextResponse.json({ error: "There is no cancellation waiting for approval on this invoice." }, { status: 409 });
  }

  const refusal = approveRefusal(dbUser.role, dbUser.id, st.pi_cancel_requested_by);
  if (refusal) return NextResponse.json({ error: refusal }, { status: 403 });

  const { count: paymentCount } = await admin
    .from("billing_payments")
    .select("id", { count: "exact", head: true })
    .eq("billing_statement_id", id);
  if ((paymentCount ?? 0) > 0) {
    return NextResponse.json(
      { error: "A payment has been recorded on this invoice since the request. Reverse it first, or reject the request." },
      { status: 409 },
    );
  }

  const reason = st.pi_cancel_reason ?? "Cancelled";
  const result = await executePiCancel(admin, st, reason, dbUser.id);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 409 });

  try {
    if (st.pi_cancel_requested_by) {
      await createNotificationsForUsers([st.pi_cancel_requested_by], {
        type: "invoice_cancel_approved",
        title: `${st.statement_number} cancelled`,
        body: "Your cancellation request was approved.",
        url: "/accounting/receivables",
        entityType: "billing_statement",
        entityId: id,
      });
    }
  } catch {
    console.warn("[approve-cancel] requester notification failed (non-fatal)");
  }

  logAudit(supabase, {
    entityType: "billing_statement",
    entityId: id,
    action: "update",
    performedBy: dbUser.id,
    changes: {
      status: { old: st.status, new: "voided" },
      cancel_reason: { old: null, new: reason },
      cancel_requested_by: { old: null, new: st.pi_cancel_requested_by },
      cancel_approved_by: { old: null, new: dbUser.id },
      ...(Object.values(result.released).some((n) => n > 0) ? { released_usage: { old: null, new: result.released } } : {}),
    },
  });

  return NextResponse.json({ success: true });
}
