import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { canApproveTransfer, canRejectTransfer } from "@/lib/deposit-transfer";

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("reject"), reason: z.string().trim().min(3, "Enter a reason").max(1000) }),
]);

/** PATCH /api/deposit-transfers/[id] — approve or reject a pending transfer. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: me } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!me) return NextResponse.json({ error: "User not found" }, { status: 403 });

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

  const admin = createAdminClient();
  const { data: transfer } = await admin
    .from("deposit_transfers")
    .select("from_lead_id, to_lead_id, amount, status, requested_by")
    .eq("id", id)
    .single();
  if (!transfer) return NextResponse.json({ error: "Transfer not found" }, { status: 404 });
  if (transfer.status !== "pending_approval") {
    return NextResponse.json({ error: "This transfer has already been decided" }, { status: 409 });
  }

  if (parsed.data.action === "approve") {
    if (!canApproveTransfer(me.role, me.id, transfer.requested_by)) {
      return NextResponse.json({ error: "Only an admin who did not request this transfer can approve it" }, { status: 403 });
    }
    const { data, error } = await admin.rpc("approve_deposit_transfer", { p_transfer_id: id, p_approved_by: me.id });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    const result = data?.[0] as { success: boolean; error: string | null } | undefined;
    if (!result?.success) return NextResponse.json({ error: result?.error || "Could not approve" }, { status: 400 });
  } else {
    if (!canRejectTransfer(me.role, me.id, transfer.requested_by)) {
      return NextResponse.json({ error: "Only an admin or the person who requested it can reject this transfer" }, { status: 403 });
    }
    // The status condition makes a reject that races an approval a no-op.
    const { data: updated, error } = await admin
      .from("deposit_transfers")
      .update({ status: "rejected", rejected_by: me.id, rejected_at: new Date().toISOString(), rejection_reason: parsed.data.reason })
      .eq("id", id)
      .eq("status", "pending_approval")
      .select("id");
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!updated?.length) return NextResponse.json({ error: "This transfer has already been decided" }, { status: 409 });
  }

  for (const leadId of [transfer.from_lead_id, transfer.to_lead_id]) {
    logAudit(supabase, {
      entityType: "lead",
      entityId: leadId,
      action: "update",
      performedBy: me.id,
      changes: {
        [`deposit_transfer_${parsed.data.action === "approve" ? "approved" : "rejected"}`]: {
          old: null,
          new: { transfer_id: id, from_lead_id: transfer.from_lead_id, to_lead_id: transfer.to_lead_id, amount: Number(transfer.amount) },
        },
      },
    });
  }

  return NextResponse.json({ data: { id } });
}
