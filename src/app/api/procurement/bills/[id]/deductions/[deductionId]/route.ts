import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { chainLockedResponse } from "@/lib/procurement/chain-lock";

/**
 * DELETE /api/procurement/bills/[id]/deductions/[deductionId]
 *
 * Withdraws a claim nobody has decided yet. Whoever added it (or an admin) may; an accepted
 * or rejected deduction is a decision and can't be withdrawn here. The row is kept
 * (status = withdrawn) so the history survives.
 */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; deductionId: string }> },
) {
  const { id, deductionId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  const { data: ded } = await supabase
    .from("vendor_bill_deductions")
    .select("id, bill_id, status, added_by, kind, claimed_amount")
    .eq("id", deductionId)
    .eq("bill_id", id)
    .single();
  if (!ded) return NextResponse.json({ error: "Deduction not found" }, { status: 404 });
  if (ded.added_by !== dbUser.id && dbUser.role !== "admin") {
    return NextResponse.json({ error: "Only the person who added it, or an admin, can withdraw this deduction." }, { status: 403 });
  }
  if (ded.status !== "claimed") {
    return NextResponse.json({ error: "This deduction has already been decided and can't be withdrawn." }, { status: 409 });
  }

  const lockedChain = await chainLockedResponse(supabase, { billId: id });
  if (lockedChain) return lockedChain;

  const admin = createAdminClient();
  // Compare-and-set on status so a decision made a moment ago isn't overwritten.
  const { data: updated, error } = await admin
    .from("vendor_bill_deductions")
    .update({ status: "withdrawn" })
    .eq("id", deductionId)
    .eq("status", "claimed")
    .select("id");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!updated?.length) {
    return NextResponse.json({ error: "This deduction was just decided and can't be withdrawn." }, { status: 409 });
  }

  logAudit(admin, {
    entityType: "vendor_bill",
    entityId: id,
    action: "update",
    performedBy: dbUser.id,
    changes: { deduction_withdrawn: { old: `${ded.kind} ₹${ded.claimed_amount}`, new: "withdrawn" } },
  });

  return NextResponse.json({ data: { id: deductionId, status: "withdrawn" } });
}
