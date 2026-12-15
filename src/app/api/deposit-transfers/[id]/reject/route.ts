import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { requireRole } from "@/lib/exit-settlement-server";

const schema = z.object({ reason: z.string().trim().min(1, "A reason is required") });

/** POST /api/deposit-transfers/[id]/reject — an admin, or whoever asked, cancels a pending move. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireRole(["admin", "manager", "sales_rep"], "You can't reject a deposit move.");
  if ("error" in auth) return auth.error;
  const { me } = auth;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid request" }, { status: 400 });

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("reject_deposit_transfer", { p_transfer_id: id, p_by: me.id, p_reason: parsed.data.reason });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const result = data?.[0] as { success: boolean; error: string | null } | undefined;
  if (!result?.success) return NextResponse.json({ error: result?.error || "Could not reject" }, { status: 400 });

  const { data: t } = await admin.from("deposit_transfers").select("from_lead_id, amount").eq("id", id).single();
  if (t) {
    logAudit(admin, {
      entityType: "lead", entityId: t.from_lead_id as string, action: "deposit_transfer_rejected", performedBy: me.id,
      changes: { amount: { old: Number(t.amount), new: null }, reason: { old: null, new: parsed.data.reason } },
    });
  }
  return NextResponse.json({ ok: true });
}
