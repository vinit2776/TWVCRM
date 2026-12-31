import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { canRecordPayments } from "@/lib/constants";
import { parseReceiptForm } from "@/lib/receipt-input";
import { recordDepositReceipt } from "@/lib/deposit-receipt-server";
import { closeDepositReportForRecordedPayment } from "@/lib/queries/close-report-on-payment";

/**
 * POST /api/proposals/[id]/deposit-instalments/[instalmentId]/payment
 *
 * Records a manually verified payment (bank transfer etc.) against ONE asked
 * part. multipart/form-data: amount, payment_date?, reference?,
 * payment_medium?, notes (≥10 chars, internal), payment_proof? (file).
 *
 * The amount is whatever arrived, up to what is left of the deposit. A part
 * paid short is settled for what came in and the rest stays to be collected.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; instalmentId: string }> },
) {
  const { id, instalmentId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: actor } = await supabase
    .from("users").select("id, role").eq("auth_id", user.id).maybeSingle();
  if (!actor || !canRecordPayments(actor.role)) {
    return NextResponse.json(
      { error: "Only admin or accounts can record a deposit payment. Use \"Report paid\" to tell accounts about one." },
      { status: 403 },
    );
  }

  const input = parseReceiptForm(await request.formData());
  if ("error" in input) return NextResponse.json({ error: input.error }, { status: 400 });

  const admin = createAdminClient();
  const result = await recordDepositReceipt(supabase, admin, {
    proposalId: id, instalmentId, actorId: actor.id, input,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

  await closeDepositReportForRecordedPayment(admin, {
    entityType: "proposal_deposit", entityId: id, amount: input.amount, actorId: actor.id,
  });

  return NextResponse.json({ data: result });
}
