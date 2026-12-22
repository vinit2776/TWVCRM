import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { ELECTRICITY_REJECT_SELECT, rejectElectricityBill } from "@/lib/electricity-reject";
import { zodErrorResponse } from "@/lib/validations";

const schema = z.object({ reason: z.string().trim().min(1, "Give a reason") });

/**
 * POST /api/electricity-bills/[id]/reject — admin only.
 *
 * The landlord bill stays a draft, marked rejected with the reason, so its
 * creator can fix it and send it for approval again (see ../resubmit). Its
 * linked payable is rejected with it, or approving later would leave the two
 * out of step (the approve RPC only touches a payable that is still pending).
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const authClient = await createClient();
  const { data: { user } } = await authClient.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const supabase = createAdminClient();
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });
  if (dbUser.role !== "admin") return NextResponse.json({ error: "Only an admin can reject an electricity bill" }, { status: 403 });

  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });
  const reason = parsed.data.reason;

  const { data: bill } = await supabase
    .from("electricity_bills")
    .select(ELECTRICITY_REJECT_SELECT)
    .eq("id", id)
    .single();
  if (!bill) return NextResponse.json({ error: "Bill not found" }, { status: 404 });
  if (bill.bill_side !== "landlord") return NextResponse.json({ error: "Only landlord bills are approved or rejected" }, { status: 422 });
  if (bill.status !== "draft") return NextResponse.json({ error: `Bill is already ${bill.status}` }, { status: 409 });
  if (bill.rejected_at) return NextResponse.json({ error: "This bill is already rejected" }, { status: 409 });

  let result: Awaited<ReturnType<typeof rejectElectricityBill>>;
  try {
    result = await rejectElectricityBill(supabase, bill, { actorId: dbUser.id, auditBy: dbUser.id, reason });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not reject the bill" }, { status: 500 });
  }
  if (!result.updated) return NextResponse.json({ error: "The bill changed while you were deciding. Refresh and try again." }, { status: 409 });
  const payableRejected = result.payableRejected;

  return NextResponse.json({ data: { id, payable_rejected: payableRejected } });
}
