import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { chainLockedResponse } from "@/lib/procurement/chain-lock";
import { newDeductionSchema } from "@/lib/procurement/bill-deductions";
import { addBillDeduction, canActOnBillDeductions } from "@/lib/procurement/bill-deductions-server";

/**
 * GET  /api/procurement/bills/[id]/deductions — the bill's deductions with their proof files.
 * POST /api/procurement/bills/[id]/deductions — claim a deduction (discount / credit note /
 *      damage recovery). The uploader or the approver may; allowed until the first payment,
 *      and on an approved bill it sends the bill back for approval (the screen asks first).
 *
 * Deciding a claim (accept / change / reject) is the approver's and ships in a later change.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data, error } = await supabase
    .from("vendor_bill_deductions")
    .select(
      "*, adder:users!vendor_bill_deductions_added_by_fkey(id, full_name), decider:users!vendor_bill_deductions_decided_by_fkey(id, full_name), files:vendor_bill_deduction_files(id, file_url, file_name, file_role, created_at)",
    )
    .eq("bill_id", id)
    .order("created_at", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ data: data ?? [] });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  const { data: bill } = await supabase.from("vendor_bills").select("id, created_by").eq("id", id).single();
  if (!bill) return NextResponse.json({ error: "Bill not found" }, { status: 404 });
  if (!canActOnBillDeductions(dbUser.role, dbUser.id, bill.created_by)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  const lockedChain = await chainLockedResponse(supabase, { billId: id });
  if (lockedChain) return lockedChain;

  const parsed = newDeductionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid deduction" }, { status: 400 });
  }

  const result = await addBillDeduction(createAdminClient(), { billId: id, userId: dbUser.id, input: parsed.data });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ data: { id: result.id, approval_reset: result.approvalReset } }, { status: 201 });
}
