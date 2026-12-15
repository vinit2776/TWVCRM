/**
 * Fingerprint enrollment started from the CRM (for doors with no keypad).
 * The events cron also records an enrollment-complete event (405) and does the
 * same update, so everything here is safe to repeat.
 */
import { recordEnrollmentEvent } from "@/lib/enrollment-events";
import type { SupabaseClient } from "@supabase/supabase-js";
import { setUserActive, type CosecDevice } from "@/lib/cosec";

/** Roles that may start an enrollment: it puts a physical door device into enrollment mode. */
export const ENROLLMENT_ROLES = ["admin", "manager", "office_admin", "floor_manager", "it_manager", "it_technician"] as const;

/** How long the person has at the reader, shown as the countdown. */
export const ENROLLMENT_WINDOW_SECONDS = 60;

/** The status a person reaches once their fingerprint is enrolled: keeps a card they already have. */
export function statusAfterFingerprint(row: { enrollment_status: string; card_enrolled_at: string | null }): string {
  return row.card_enrolled_at || row.enrollment_status === "card_enrolled" || row.enrollment_status === "fully_enrolled"
    ? "fully_enrolled"
    : "biometric_enrolled";
}

/** Activate the person on the device and record the enrollment. */
export async function markFingerprintEnrolled(
  admin: SupabaseClient,
  row: { id: string; cosec_user_id: string; enrollment_status: string; card_enrolled_at: string | null },
  device: CosecDevice
): Promise<string> {
  await setUserActive(device, row.cosec_user_id, true);
  const now = new Date().toISOString();
  const status = statusAfterFingerprint(row);
  await admin
    .from("cosec_access_users")
    .update({ enrollment_status: status, biometric_enrolled_at: now, updated_at: now })
    .eq("id", row.id);
  await recordEnrollmentEvent(admin, { accessUserId: row.id, kind: "fingerprint_enrolled", detail: "Confirmed by the door", once: true });
  return status;
}
