import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { createNotification } from "@/lib/in-app-notifications";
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
    .select("id, bill_side, status, rejected_at, bill_month, bill_year, vendor_bill_id, created_by, locations(name)")
    .eq("id", id)
    .single();
  if (!bill) return NextResponse.json({ error: "Bill not found" }, { status: 404 });
  if (bill.bill_side !== "landlord") return NextResponse.json({ error: "Only landlord bills are approved or rejected" }, { status: 422 });
  if (bill.status !== "draft") return NextResponse.json({ error: `Bill is already ${bill.status}` }, { status: 409 });
  if (bill.rejected_at) return NextResponse.json({ error: "This bill is already rejected" }, { status: 409 });

  const now = new Date().toISOString();
  const { data: updated, error } = await supabase
    .from("electricity_bills")
    .update({ rejection_reason: reason, rejected_at: now, rejected_by: dbUser.id })
    .eq("id", id)
    .eq("status", "draft")
    .is("rejected_at", null)
    .select("id")
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!updated) return NextResponse.json({ error: "The bill changed while you were deciding. Refresh and try again." }, { status: 409 });

  // The payable made with this bill goes with it, only while it is still waiting.
  let payableRejected = false;
  if (bill.vendor_bill_id) {
    const { data: vb } = await supabase
      .from("vendor_bills")
      .update({ approval_status: "rejected", rejection_reason: `Electricity bill rejected: ${reason}`, rejection_outcome: null })
      .eq("id", bill.vendor_bill_id)
      .eq("approval_status", "pending")
      .select("id")
      .maybeSingle();
    payableRejected = !!vb;
  }

  await logAudit(supabase, {
    entityType: "electricity_bill",
    entityId: id,
    action: "update",
    performedBy: dbUser.id,
    changes: {
      rejected_at: { old: null, new: now },
      rejection_reason: { old: null, new: reason },
      ...(payableRejected ? { vendor_bill_rejected: { old: null, new: bill.vendor_bill_id } } : {}),
    },
  });

  if (bill.created_by && bill.created_by !== dbUser.id) {
    const loc = (Array.isArray(bill.locations) ? bill.locations[0] : bill.locations) as { name?: string } | null;
    await createNotification({
      userId: bill.created_by,
      type: "electricity_bill_rejected",
      title: `Electricity bill for ${loc?.name ?? "a location"} (${bill.bill_month}/${bill.bill_year}) was rejected`,
      body: `${reason}. Fix it and send it for approval again.`,
      url: "/procurement/electricity",
      entityType: "electricity_bill",
      entityId: id,
    }).catch((e) => console.error("[electricity reject] notify failed", e instanceof Error ? e.message : e));
  }

  return NextResponse.json({ data: { id, payable_rejected: payableRejected } });
}
