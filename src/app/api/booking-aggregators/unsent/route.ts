import { NextResponse } from "next/server";
import { requireRole } from "@/lib/booking-aggregator-auth";

/** GET: checked-out aggregator bookings whose proforma has not been sent, oldest first. */
export async function GET() {
  const auth = await requireRole();
  if ("response" in auth) return auth.response;
  const { data, error } = await auth.supabase
    .from("bookings")
    .select("id, booking_number, booking_date, guest_name, total_amount_with_gst, booking_aggregator:booking_aggregators!bookings_booking_aggregator_id_fkey(name)")
    .not("booking_aggregator_id", "is", null)
    .eq("status", "checked_out")
    .neq("payment_status", "waived")
    .is("pi_sent_at", null)
    .order("booking_date")
    .limit(100);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ data: data ?? [] });
}
