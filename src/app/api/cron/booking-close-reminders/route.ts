import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { createNotification } from "@/lib/in-app-notifications";
import { withCronHealth } from "@/lib/cron-ping";
import { istDate } from "@/lib/process-registry";
import { OPEN_BOOKING_STATUSES, buildReminders, pendingBookings, type OpenBooking } from "@/lib/booking-pending";

const NOTIFY_TYPE = "booking_pending_close";

/**
 * GET /api/cron/booking-close-reminders
 *
 * Daily 9:30 am IST. Reminds staff about past bookings that are still open, so
 * they can be closed out and invoiced. In-app notification only: no email, no
 * push, nothing to customers. A rerun on the same day adds nothing (the title
 * carries the date).
 *
 * ?dry=1 returns what would be sent without writing anything.
 */
async function handler(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const dry = request.nextUrl.searchParams.get("dry") === "1";
  const admin = createAdminClient();
  const now = new Date();
  const today = istDate(now);

  const { data: rows, error } = await admin
    .from("bookings")
    .select("id, booking_number, booking_date, status, customer_type, payment_status, total_amount, total_amount_with_gst, created_by")
    .in("status", [...OPEN_BOOKING_STATUSES])
    .lt("booking_date", today)
    .limit(1000);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const pending = pendingBookings((rows ?? []) as OpenBooking[], now);
  if (pending.length === 0) return NextResponse.json({ pending: 0, notified: 0 });

  const { data: users, error: usersError } = await admin
    .from("users")
    .select("id, role")
    .eq("is_active", true);
  if (usersError) return NextResponse.json({ error: usersError.message }, { status: 500 });

  const managers = (users ?? []).filter((u) => u.role === "manager");
  const reminders = buildReminders(pending, {
    activeUserIds: new Set((users ?? []).map((u) => u.id as string)),
    managerIds: (managers.length ? managers : (users ?? []).filter((u) => u.role === "admin")).map((u) => u.id as string),
    today,
  });

  const { data: existing } = await admin
    .from("notifications")
    .select("user_id, title")
    .eq("type", NOTIFY_TYPE)
    .in("title", reminders.map((r) => r.title));
  const sent = new Set((existing ?? []).map((n) => `${n.user_id}|${n.title}`));
  const fresh = reminders.filter((r) => !sent.has(`${r.userId}|${r.title}`));

  if (dry) return NextResponse.json({ dry: true, pending: pending.length, wouldNotify: fresh.map((r) => r.title) });

  for (const r of fresh) {
    await createNotification({ userId: r.userId, type: NOTIFY_TYPE, title: r.title, body: r.body, url: "/bookings" });
  }
  return NextResponse.json({ pending: pending.length, notified: fresh.length });
}

export const GET = withCronHealth("cron/booking-close-reminders", handler);
