import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { canRaiseRepairBill, repairStage } from "@/lib/procurement/amc-repair-bill";

/**
 * GET /api/procurement/amc/[id]/events/[eventId]/repair
 * What the repair-bill form needs to prefill: the contract's vendor and company, and what broke.
 * Only for a breakdown the AMC does not cover that has no live repair bill yet.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; eventId: string }> }
) {
  const { id: poId, eventId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });
  if (!canRaiseRepairBill(dbUser.role)) return NextResponse.json({ error: "You can't raise a bill" }, { status: 403 });

  const { data: ev } = await supabase
    .from("amc_service_events")
    .select("id, event_type, cover_status, voided_at, issue_description, event_date, not_covered_reason, purchase_orders(po_number, vendor_id, company_id)")
    .eq("id", eventId)
    .eq("po_id", poId)
    .maybeSingle();
  const po = ev?.purchase_orders as unknown as { po_number: string; vendor_id: string; company_id: string } | null;
  if (!ev || !po || ev.event_type !== "breakdown" || ev.voided_at) {
    return NextResponse.json({ error: "Breakdown not found" }, { status: 404 });
  }
  if (ev.cover_status !== "not_covered") {
    return NextResponse.json({ error: "This breakdown is not marked as not covered" }, { status: 422 });
  }

  const { data: bills } = await supabase.from("vendor_bills").select("approval_status, payment_status").eq("amc_event_id", eventId);
  if (repairStage(bills) !== "needed") {
    return NextResponse.json({ error: "This breakdown already has a repair bill" }, { status: 409 });
  }

  return NextResponse.json({
    data: {
      po_number: po.po_number,
      vendor_id: po.vendor_id,
      company_id: po.company_id,
      issue_description: ev.issue_description,
      event_date: ev.event_date,
      not_covered_reason: ev.not_covered_reason,
    },
  });
}
