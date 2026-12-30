import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { createNotification } from "@/lib/in-app-notifications";
import { canDecideCash } from "@/lib/petty-cash-box";
import { rpcError, slipContext } from "@/lib/petty-cash-slips-server";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("reject"), note: z.string().trim().min(3, "Say why").max(300) }),
]);

/** PATCH — an admin accepts or rejects the difference found in a box count. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ countId: string }> }) {
  const { countId } = await params;
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  if (!canDecideCash(ctx.user.role)) return NextResponse.json({ error: "Only an admin decides this." }, { status: 403 });
  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const approve = parsed.data.action === "approve";

  const { error } = await ctx.admin.rpc("pc_box_count_decide", {
    p_id: countId, p_admin: ctx.user.id, p_approve: approve, p_note: parsed.data.action === "reject" ? parsed.data.note : null,
  });
  if (error) return rpcError(error.message);
  logAudit(ctx.supabase, { entityType: "pc_box_request", entityId: countId, action: "update", performedBy: ctx.user.id,
    changes: { box_count: { old: "waiting", new: approve ? "approved" : "rejected" } } });
  const { data: row } = await ctx.admin.from("petty_cash_box_counts").select("counted_by").eq("id", countId).single();
  if (row) {
    await createNotification({ userId: row.counted_by, type: "petty_cash_slip", title: `Box count ${approve ? "approved" : "not approved"}`,
      body: parsed.data.action === "reject" ? parsed.data.note : "The box figure now matches your count.",
      url: "/petty-cash?tab=cash-desk", entityType: "pc_box_request", entityId: countId });
  }
  return NextResponse.json({ success: true });
}
