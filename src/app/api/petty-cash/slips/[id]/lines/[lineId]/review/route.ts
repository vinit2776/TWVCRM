import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { createNotification } from "@/lib/in-app-notifications";
import { canReview } from "@/lib/petty-cash-slips";
import { loadSlip, rpcError, saveVoucher, slipContext } from "@/lib/petty-cash-slips-server";
import { formatCurrency } from "@/lib/utils";

const schema = z.discriminatedUnion("accept", [
  z.object({ accept: z.literal(true), head_id: z.string().uuid().optional(), voucher_no: z.string().trim().max(60).optional() }),
  z.object({ accept: z.literal(false), note: z.string().trim().min(3, "Say what is wrong, so they can fix it").max(500) }),
]);

/** POST — Accounts accepts one line under an accounting head, or sends it back with a reason. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string; lineId: string }> }) {
  const { id, lineId } = await params;
  const ctx = await slipContext();
  if (ctx instanceof NextResponse) return ctx;
  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const body = parsed.data;

  const slip = await loadSlip(ctx, id);
  const line = slip?.lines.find((l) => l.id === lineId);
  if (!slip || !line) return NextResponse.json({ error: "Line not found" }, { status: 404 });
  const allowed = canReview(ctx.user.role, ctx.user.id, slip);
  if (!allowed.ok) return NextResponse.json({ error: allowed.reason }, { status: 403 });

  // Approving is the moment it is entered in Tally, so it cannot be left for later.
  const voucher = body.accept && line.kind !== "return" ? body.voucher_no : undefined;
  if (body.accept && line.kind !== "return" && !voucher) {
    return NextResponse.json({ error: "Enter it in Tally, then type the voucher number here." }, { status: 400 });
  }

  const { data: status, error } = await ctx.admin.rpc("pc_review_line", {
    p_line_id: lineId, p_user: ctx.user.id, p_accept: body.accept,
    p_head_id: body.accept ? body.head_id ?? null : null, p_note: body.accept ? null : body.note,
  });
  if (error) return rpcError(error.message);
  // If this fails the line shows "Voucher number missing", where it can be filled in.
  if (voucher) await saveVoucher(ctx, [lineId], voucher);

  logAudit(ctx.supabase, { entityType: "pc_slip", entityId: id, action: "update", performedBy: ctx.user.id,
    changes: { line: { old: `${line.kind} ${line.amount}`, new: body.accept ? `accepted${voucher ? `, Tally ${voucher}` : ""}` : "rejected" } } });

  if (slip.person_id && (!body.accept || status === "cleared")) {
    await createNotification({
      userId: slip.person_id, type: "petty_cash_slip",
      title: body.accept ? `${slip.slip_number} is cleared` : `Accounts rejected ${formatCurrency(line.amount)}`,
      body: body.accept ? `${slip.purpose}: nothing more to do.` : `${body.note} (${line.description})`,
      url: "/petty-cash?tab=my-cash", entityType: "pc_slip", entityId: id,
    });
  }
  return NextResponse.json({ status });
}
