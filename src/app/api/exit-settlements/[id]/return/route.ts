import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { SETTLEMENT_APPROVE_ROLES } from "@/lib/exit-settlement";
import { loadSettlementForAction, requireRole, returnExitSettlement } from "@/lib/exit-settlement-server";

const schema = z.object({ reason: z.string().trim().min(1, "A reason is required") });

/** POST /api/exit-settlements/[id]/return — admin sends it back; the charges unlock. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireRole(SETTLEMENT_APPROVE_ROLES, "Only an admin can return an exit settlement.");
  if ("error" in auth) return auth.error;
  const { me } = auth;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid request" }, { status: 400 });

  const admin = createAdminClient();
  const loaded = await loadSettlementForAction(admin, id);
  if (!loaded) return NextResponse.json({ error: "Not found" }, { status: 404 });
  let returned: boolean;
  try {
    returned = await returnExitSettlement(admin, loaded, { actorId: me.id, auditBy: me.id, reason: parsed.data.reason });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not return the settlement" }, { status: 500 });
  }
  if (!returned) return NextResponse.json({ error: "Only a settlement awaiting approval can be returned." }, { status: 409 });
  return NextResponse.json({ ok: true });
}
