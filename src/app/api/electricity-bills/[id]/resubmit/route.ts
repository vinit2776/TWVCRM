import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";

/** Roles that can capture a landlord electricity bill (see POST /api/electricity-bills). */
const CAPTURE_ROLES = ["admin", "manager", "accounts", "office_admin"];

/**
 * POST /api/electricity-bills/[id]/resubmit — send a rejected landlord bill
 * for approval again. Its creator or anyone who can capture bills may do it.
 * The payable that was rejected with it goes back to pending.
 */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authClient = await createClient();
  const { data: { user } } = await authClient.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const supabase = createAdminClient();
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  const { data: bill } = await supabase
    .from("electricity_bills")
    .select("id, bill_side, status, rejected_at, rejection_reason, vendor_bill_id, created_by")
    .eq("id", id)
    .single();
  if (!bill) return NextResponse.json({ error: "Bill not found" }, { status: 404 });
  if (bill.created_by !== dbUser.id && !CAPTURE_ROLES.includes(dbUser.role)) {
    return NextResponse.json({ error: "Only the person who captured this bill, or accounts, office admin, manager or admin, can send it again" }, { status: 403 });
  }
  if (bill.status !== "draft" || !bill.rejected_at) {
    return NextResponse.json({ error: "Only a rejected draft can be sent for approval again" }, { status: 422 });
  }

  const { data: updated, error } = await supabase
    .from("electricity_bills")
    .update({ rejection_reason: null, rejected_at: null, rejected_by: null })
    .eq("id", id)
    .eq("status", "draft")
    .not("rejected_at", "is", null)
    .select("id")
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!updated) return NextResponse.json({ error: "The bill changed. Refresh and try again." }, { status: 409 });

  // Bring back the payable only if it was rejected together with this bill.
  let payableReopened = false;
  if (bill.vendor_bill_id) {
    const { data: vb } = await supabase
      .from("vendor_bills")
      .update({ approval_status: "pending", rejection_reason: null, rejection_outcome: null })
      .eq("id", bill.vendor_bill_id)
      .eq("approval_status", "rejected")
      .like("rejection_reason", "Electricity bill rejected:%")
      .select("id")
      .maybeSingle();
    payableReopened = !!vb;
  }

  await logAudit(supabase, {
    entityType: "electricity_bill",
    entityId: id,
    action: "update",
    performedBy: dbUser.id,
    changes: {
      rejected_at: { old: bill.rejected_at, new: null },
      rejection_reason: { old: bill.rejection_reason, new: null },
      ...(payableReopened ? { vendor_bill_reopened: { old: null, new: bill.vendor_bill_id } } : {}),
    },
  });

  return NextResponse.json({ data: { id, payable_reopened: payableReopened } });
}
