import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { attendeeExtrasDue, EXTRAS_SETTLED_ALLOWANCE } from "@/lib/aggregator-booking";

export interface PendingExtras {
  id: string;
  booking_number: string;
  booking_date: string;
  guest_name: string | null;
  due: number;
  reason: string | null;
  waive_requested: boolean;
}

// GET: every checked-out aggregator booking whose attendee still owes for extras,
// whatever its date. It leaves this list only when paid or waived off.
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let query = supabase
    .from("bookings")
    .select(
      "id, booking_number, booking_date, guest_name, total_amount, total_amount_with_gst, booking_addons!inner(total_with_gst), booking_payments(amount, status, payment_mode, payer)",
    )
    .not("booking_aggregator_id", "is", null)
    .eq("status", "checked_out")
    .neq("payment_status", "waived")
    .order("booking_date", { ascending: true })
    .limit(1000);
  const location = request.nextUrl.searchParams.get("location_id");
  if (location) query = query.eq("location_id", location);
  const { data, error } = await query;
  if (error) {
    console.error("[pending-extras] load failed:", error.message);
    return NextResponse.json({ error: "Pending payments could not be loaded" }, { status: 500 });
  }

  const ids = (data ?? []).map((b) => b.id);
  const { data: dues } = ids.length
    ? await supabase
        .from("booking_extra_dues")
        .select("booking_id, unpaid_reason, waive_requested_at, waived_amount")
        .in("booking_id", ids)
    : { data: [] };
  const byId = new Map((dues ?? []).map((d) => [d.booking_id as string, d]));

  const pending: PendingExtras[] = [];
  for (const b of data ?? []) {
    const extra = byId.get(b.id);
    const due = attendeeExtrasDue(b, b.booking_addons ?? [], b.booking_payments ?? [], Number(extra?.waived_amount) || 0);
    if (due <= EXTRAS_SETTLED_ALLOWANCE) continue;
    pending.push({
      id: b.id,
      booking_number: b.booking_number,
      booking_date: b.booking_date,
      guest_name: b.guest_name,
      due,
      reason: extra?.unpaid_reason ?? null,
      waive_requested: !!extra?.waive_requested_at,
    });
  }
  return NextResponse.json({ data: pending });
}
