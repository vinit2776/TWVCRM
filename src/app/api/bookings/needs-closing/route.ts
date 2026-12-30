import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { istDate } from "@/lib/process-registry";
import { OPEN_BOOKING_STATUSES, pendingBookings, type OpenBooking } from "@/lib/booking-pending";

export const dynamic = "force-dynamic";

interface Row extends OpenBooking {
  guest_name: string | null;
  lead: { first_name: string | null; last_name: string | null } | null;
  space: { name: string | null } | null;
}

/** GET /api/bookings/needs-closing — past-dated bookings that are still open. */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const locationId = request.nextUrl.searchParams.get("location_id");
  const now = new Date();

  let query = supabase
    .from("bookings")
    .select(
      "id, booking_number, booking_date, status, customer_type, payment_status, total_amount, total_amount_with_gst, created_by, guest_name," +
      " lead:leads!bookings_lead_id_fkey(first_name, last_name)," +
      " space:spaces!bookings_space_id_fkey(name)",
    )
    .in("status", [...OPEN_BOOKING_STATUSES])
    .lt("booking_date", istDate(now))
    .order("booking_date", { ascending: true })
    .limit(500);
  if (locationId) query = query.eq("location_id", locationId);

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ data: pendingBookings((data ?? []) as unknown as Row[], now) });
}
