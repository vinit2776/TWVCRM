import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { rpcError, slipContext } from "@/lib/petty-cash-slips-server";

const schema = z.object({ purpose: z.string().trim().min(3, "Say what it was for").max(500) });

/** POST — "I paid with my own money": opens a claim with nothing given. Bills are added like any slip. */
export async function POST(request: NextRequest) {
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

  const { data, error } = await ctx.admin.rpc("pc_create_claim", {
    p_person_id: ctx.user.id, p_person_name: ctx.user.full_name, p_purpose: parsed.data.purpose, p_created_by: ctx.user.id,
  });
  if (error) return rpcError(error.message);
  const claim = data as { id: string; slip_number: string };
  logAudit(ctx.supabase, { entityType: "pc_slip", entityId: claim.id, action: "create", performedBy: ctx.user.id,
    changes: { claim: { old: null, new: parsed.data.purpose } } });
  return NextResponse.json({ data: claim }, { status: 201 });
}
