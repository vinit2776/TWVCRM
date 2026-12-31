import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { createNotification } from "@/lib/in-app-notifications";
import { canApproveSpend } from "@/lib/petty-cash-slips";
import { loadSlip, rpcError, slipContext } from "@/lib/petty-cash-slips-server";
import { formatCurrency } from "@/lib/utils";

const schema = z.object({ approve: z.boolean(), note: z.string().trim().max(500).optional() })
  .refine((b) => b.approve || (b.note?.length ?? 0) >= 3, { message: "Say why it is rejected. The person will read it." });

/** POST — an admin or manager approves (or rejects) one large spend, before Accounts can account it. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string; lineId: string }> }) {
  const { id, lineId } = await params;
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  if (!canApproveSpend(ctx.user.role)) return NextResponse.json({ error: "Only an admin or manager can approve a spend." }, { status: 403 });
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

  const slip = await loadSlip(ctx, id);
  const line = slip?.lines.find((l) => l.id === lineId);
  if (!slip || !line) return NextResponse.json({ error: "Line not found" }, { status: 404 });

  const { approve, note } = parsed.data;
  const { error } = await ctx.admin.rpc("pc_approve_line", {
    p_line_id: lineId, p_user: ctx.user.id, p_approve: approve, p_note: approve ? null : note,
  });
  if (error) return rpcError(error.message);

  logAudit(ctx.supabase, { entityType: "pc_slip", entityId: id, action: "update", performedBy: ctx.user.id,
    changes: { large_spend: { old: `${line.kind} ${line.amount}`, new: approve ? "approved" : "rejected" } } });
  if (slip.person_id) {
    await createNotification({
      userId: slip.person_id, type: "petty_cash_slip",
      title: `${formatCurrency(line.amount)} ${approve ? "approved, now with Accounts" : "rejected"}`,
      body: approve ? line.description : `${note} (${line.description})`,
      url: "/petty-cash?tab=my-cash", entityType: "pc_slip", entityId: id,
    });
  }
  return NextResponse.json({ success: true });
}
