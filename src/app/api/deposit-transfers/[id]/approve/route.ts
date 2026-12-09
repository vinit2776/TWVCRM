import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { requireRole } from "@/lib/exit-settlement-server";

/** POST /api/deposit-transfers/[id]/approve — an admin other than the requester approves the move. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireRole(["admin"], "Only an admin can approve moving a deposit to another customer.");
  if ("error" in auth) return auth.error;
  const { me } = auth;

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("approve_deposit_transfer", { p_transfer_id: id, p_approved_by: me.id });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const result = data?.[0] as { success: boolean; error: string | null } | undefined;
  if (!result?.success) return NextResponse.json({ error: result?.error || "Could not approve" }, { status: 400 });

  const { data: t } = await admin.from("deposit_transfers").select("from_lead_id, to_lead_id, amount").eq("id", id).single();
  if (t) {
    logAudit(admin, {
      entityType: "lead", entityId: t.from_lead_id as string, action: "deposit_transfer_approved", performedBy: me.id,
      changes: { amount: { old: null, new: Number(t.amount) }, to_lead_id: { old: null, new: t.to_lead_id } },
    });
  }
  return NextResponse.json({ ok: true });
}
