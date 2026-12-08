import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { chainLockedResponse } from "@/lib/procurement/chain-lock";
import {
  billGrossPayable,
  deductionsExceedBill,
  validateDecision,
  type DeductionLike,
} from "@/lib/procurement/bill-deductions";

/**
 * POST /api/procurement/bills/[id]/deductions/[deductionId]/decide
 *
 * The approver (admin, same as approving the bill) accepts a claim as claimed, accepts it for a
 * smaller amount (a note is required), or rejects it (a note is required). Only while the bill
 * is pending: once approved, the decisions were part of what was approved and are locked — adding
 * a new claim sends the bill back to pending, and only that new claim needs deciding.
 */
const bodySchema = z.discriminatedUnion("decision", [
  z.object({
    decision: z.literal("accept"),
    accepted_amount: z.number().positive(),
    accepted_gst: z.number().min(0).default(0),
    note: z.string().trim().max(1000).optional(),
  }),
  z.object({ decision: z.literal("reject"), note: z.string().trim().max(1000) }),
]);

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; deductionId: string }> },
) {
  const { id, deductionId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role, full_name").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });
  if (dbUser.role !== "admin") {
    return NextResponse.json({ error: "Only an admin can accept or reject a deduction" }, { status: 403 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid decision" }, { status: 400 });
  const body = parsed.data;

  const { data: bill } = await supabase
    .from("vendor_bills")
    .select("id, approval_status, total_amount, gst_amount")
    .eq("id", id)
    .single();
  if (!bill) return NextResponse.json({ error: "Bill not found" }, { status: 404 });
  if (bill.approval_status !== "pending") {
    return NextResponse.json(
      { error: "Deductions can only be decided while the bill is pending approval. An approved bill's decisions are locked." },
      { status: 409 },
    );
  }

  const lockedChain = await chainLockedResponse(supabase, { billId: id });
  if (lockedChain) return lockedChain;

  const { data: all } = await supabase
    .from("vendor_bill_deductions")
    .select("id, kind, status, claimed_amount, claimed_gst, accepted_amount, accepted_gst")
    .eq("bill_id", id);
  const ded = (all ?? []).find((r) => r.id === deductionId);
  if (!ded) return NextResponse.json({ error: "Deduction not found" }, { status: 404 });
  if (ded.status !== "claimed") {
    return NextResponse.json({ error: "This deduction has already been decided or withdrawn." }, { status: 409 });
  }

  const claim = {
    kind: ded.kind,
    claimed_amount: Number(ded.claimed_amount),
    claimed_gst: Number(ded.claimed_gst),
  };
  const problem = validateDecision(
    claim,
    body.decision === "accept"
      ? { decision: "accept", acceptedAmount: body.accepted_amount, acceptedGst: body.accepted_gst, note: body.note }
      : { decision: "reject", note: body.note },
  );
  if (problem) return NextResponse.json({ error: problem }, { status: 422 });

  if (body.decision === "accept") {
    const others: DeductionLike[] = (all ?? [])
      .filter((r) => r.id !== deductionId)
      .map((r) => ({
        kind: r.kind,
        status: r.status,
        claimed_amount: Number(r.claimed_amount),
        claimed_gst: Number(r.claimed_gst),
        accepted_amount: r.accepted_amount == null ? null : Number(r.accepted_amount),
        accepted_gst: r.accepted_gst == null ? null : Number(r.accepted_gst),
      }));
    if (deductionsExceedBill(billGrossPayable(bill.total_amount, bill.gst_amount), others, body.accepted_amount + body.accepted_gst)) {
      return NextResponse.json(
        { error: "Accepted deductions would be more than the bill is worth. Lower this amount or reject another deduction." },
        { status: 422 },
      );
    }
  }

  const admin = createAdminClient();
  const now = new Date().toISOString();
  // Compare-and-set on status so two people can't decide the same claim.
  const { data: updated, error } = await admin
    .from("vendor_bill_deductions")
    .update(
      body.decision === "accept"
        ? {
            status: "accepted",
            accepted_amount: body.accepted_amount,
            accepted_gst: claim.kind === "damage_recovery" ? 0 : body.accepted_gst,
            decision_note: body.note || null,
            decided_by: dbUser.id,
            decided_at: now,
          }
        : { status: "rejected", decision_note: body.note, decided_by: dbUser.id, decided_at: now },
    )
    .eq("id", deductionId)
    .eq("status", "claimed")
    .select("id");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!updated?.length) {
    return NextResponse.json({ error: "This deduction was just decided by someone else." }, { status: 409 });
  }

  const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;
  logAudit(admin, {
    entityType: "vendor_bill",
    entityId: id,
    action: "update",
    performedBy: dbUser.id,
    changes: {
      deduction_decided: {
        old: `${claim.kind} ${inr(claim.claimed_amount + claim.claimed_gst)} claimed`,
        new:
          body.decision === "accept"
            ? `accepted ${inr(body.accepted_amount + (claim.kind === "damage_recovery" ? 0 : body.accepted_gst))}${body.note ? ` — ${body.note}` : ""}`
            : `rejected — ${body.note}`,
      },
    },
  });

  return NextResponse.json({ data: { id: deductionId, status: body.decision === "accept" ? "accepted" : "rejected" } });
}
