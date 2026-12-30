/**
 * booking-release-access.ts — SERVER-ONLY
 *
 * Takes back Wi-Fi vouchers and door access once a session is over, whether it
 * ended with Check Out or was closed out later. Fire-and-forget: a failure is
 * logged and never blocks the booking.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/server";
import { executeBookingCancellationSideEffects } from "@/lib/booking-cancel";
import { deleteUserFromDevice } from "@/lib/cosec";

interface ReleasedBooking {
  id: string;
  customer_type: string;
  space_id: string;
  booking_date: string;
  start_time: string;
  end_time: string;
}

export function releaseBookingAccess(supabase: SupabaseClient, booking: ReleasedBooking): void {
  // Only revokes vouchers — does not waive usage charge or touch waitlist.
  executeBookingCancellationSideEffects(supabase, {
    bookingId: booking.id,
    customerType: booking.customer_type,
    usageChargeId: null,
    spaceId: booking.space_id,
    bookingDate: booking.booking_date,
    startTime: booking.start_time,
    endTime: booking.end_time,
  }, { skipWaitlistOffer: true, revokeReason: "Booking checked out" })
    .catch((err: unknown) => console.error("[checkout] voucher revocation failed:", err));

  // The cron at /api/cron/cosec-booking-cleanup is the fallback for any
  // failures here, but triggering now eliminates the up-to-30-min gap.
  void (async () => {
    try {
      const adminClient = createAdminClient();
      const { data: cauRow } = await adminClient
        .from("cosec_access_users")
        .select("id, cosec_user_id, device:cosec_devices(device_ip, device_port, device_password)")
        .eq("entity_id", booking.id)
        .eq("user_type", "booking")
        .not("enrollment_status", "in", "(deleted,blocked)")
        .maybeSingle();

      if (cauRow) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const dev = cauRow.device as any; // joined row, not typed by supabase-js
        if (dev) {
          await deleteUserFromDevice(
            { ip: dev.device_ip, port: dev.device_port, password: dev.device_password },
            cauRow.cosec_user_id,
          );
        }
        const ts = new Date().toISOString();
        await adminClient
          .from("cosec_access_users")
          .update({ enrollment_status: "deleted", deleted_at: ts, updated_at: ts })
          .eq("id", cauRow.id);
      }
    } catch (err) {
      console.error("[checkout] cosec cleanup failed:", err);
    }
  })();
}
