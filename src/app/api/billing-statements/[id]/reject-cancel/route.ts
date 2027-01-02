import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";

/**
 * POST /api/billing-statements/[id]/reject-cancel
 *
 * Closes a proforma cancellation request without cancelling. The requester can
 * withdraw their own request (no reason needed); any other admin can reject it
 * and must say why. The proforma stays live either way.
 *
 * Body (JSON): { reason?: string } — required (10+ chars) unless withdrawing.
 */
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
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
    .select("id, statement_number, voided_at, pi_cancel_requested_at, pi_cancel_requested_by, pi_cancel_reason")
    .eq("id", id)
    .maybeSingle();
  if (!st) return NextResponse.json({ error: "Statement not found" }, { status: 404 });
  if (!st.pi_cancel_requested_at || st.voided_at) {
    return NextResponse.json({ error: "There is no cancellation waiting for approval on this invoice." }, { status: 409 });
  }

  const isRequester = st.pi_cancel_requested_by === dbUser.id;
  if (!isRequester && dbUser.role !== "admin") {
    return NextResponse.json({ error: "Only an admin or the person who asked can close this request" }, { status: 403 });
  }

  const body = await request.json().catch(() => ({})) as { reason?: string };
  const reason = body.reason?.trim() ?? "";
  if (!isRequester && reason.length < 10) {
    return NextResponse.json({ error: "Please give a reason (at least 10 characters)" }, { status: 400 });
  }

  const { data: cleared, error } = await admin
    .from("billing_statements")
    .update({ pi_cancel_requested_at: null, pi_cancel_requested_by: null, pi_cancel_reason: null })
    .eq("id", id)
    .not("pi_cancel_requested_at", "is", null)
    .is("voided_at", null)
    .select("id");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!cleared || cleared.length === 0) {
    return NextResponse.json({ error: "This request was already closed." }, { status: 409 });
  }

  if (!isRequester && st.pi_cancel_requested_by) {
    try {
      await createNotificationsForUsers([st.pi_cancel_requested_by], {
        type: "invoice_cancel_rejected",
        title: `${st.statement_number} not cancelled`,
        body: `Your cancellation request was rejected. Reason: ${reason}`,
        url: "/accounting/receivables",
        entityType: "billing_statement",
        entityId: id,
      });
    } catch {
      console.warn("[reject-cancel] requester notification failed (non-fatal)");
    }
  }

  logAudit(supabase, {
    entityType: "billing_statement",
    entityId: id,
    action: "update",
    performedBy: dbUser.id,
    changes: {
      [isRequester ? "pi_cancel_withdrawn" : "pi_cancel_rejected"]: {
        old: st.pi_cancel_reason,
        new: isRequester ? "withdrawn" : reason,
      },
    },
  });

  return NextResponse.json({ success: true });
}
