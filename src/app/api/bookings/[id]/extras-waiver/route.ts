import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { canOverrideAggregator, EXTRAS_SETTLED_ALLOWANCE, WAIVE_REASON_MIN } from "@/lib/aggregator-booking";
import { attendeeBalance, loadExtraDues, markPaidIfSettled } from "@/lib/booking-aggregator-server";
import { maybeCreateBookingGstTask } from "@/lib/booking-gst-task";

// GET: why extras are unpaid on this booking, and any waive off.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ data: await loadExtraDues(supabase, id) });
}

// POST: an admin or manager waives off the unpaid extras; anyone else asks them to.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase
    .from("users").select("id, role, full_name").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 401 });

  const body = await request.json().catch(() => ({}));
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length < WAIVE_REASON_MIN) {
    return NextResponse.json({ error: `Give a reason of at least ${WAIVE_REASON_MIN} characters` }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: booking } = await admin
    .from("bookings").select("id, booking_number, status, booking_aggregator_id").eq("id", id).maybeSingle();
  if (!booking?.booking_aggregator_id) {
    return NextResponse.json({ error: "This is not an aggregator booking." }, { status: 404 });
  }
  if (booking.status !== "checked_out") {
    return NextResponse.json({ error: "Extras can be waived off after checkout." }, { status: 400 });
  }
  const due = (await attendeeBalance(admin, id)) ?? 0;
  if (due <= EXTRAS_SETTLED_ALLOWANCE) {
    return NextResponse.json({ error: "Nothing is pending on this booking." }, { status: 400 });
  }

  const existing = await loadExtraDues(admin, id);
  const now = new Date().toISOString();
  const approver = canOverrideAggregator(dbUser.role);
  const { error } = await admin.from("booking_extra_dues").upsert(
    approver
      ? {
          booking_id: id,
          waived_amount: Math.round(((Number(existing?.waived_amount) || 0) + due) * 100) / 100,
          waived_reason: reason, waived_at: now, waived_by: dbUser.id,
          waive_requested_reason: null, waive_requested_at: null, waive_requested_by: null,
        }
      : { booking_id: id, waive_requested_reason: reason, waive_requested_at: now, waive_requested_by: dbUser.id },
    { onConflict: "booking_id" },
  );
  if (error) {
    console.error(`[extras-waiver] save failed for booking ${id}:`, error.message);
    return NextResponse.json({ error: "The waive off could not be saved. Try again." }, { status: 500 });
  }

  logAudit(admin, {
    entityType: "booking", entityId: id, action: "update", performedBy: dbUser.id,
    changes: { [approver ? "extras_waived" : "extras_waive_requested"]: { old: null, new: `₹${due}: ${reason}` } },
  });

  if (approver) {
    await markPaidIfSettled(admin, id);
    await maybeCreateBookingGstTask(admin, id);
  } else {
    const { data: approvers } = await admin
      .from("users").select("id").in("role", ["admin", "manager"]).eq("is_active", true);
    await createNotificationsForUsers((approvers ?? []).map((u: { id: string }) => u.id), {
      type: "booking_extras_waive_request",
      title: `Waive off asked: ${booking.booking_number}`,
      body: `₹${due} of extras. ${reason} (${dbUser.full_name ?? "staff"})`,
      url: `/bookings/${id}`,
      entityType: "booking",
      entityId: id,
    });
  }
  return NextResponse.json({ data: { waived: approver, amount: due } });
}
