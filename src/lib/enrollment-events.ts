import type { SupabaseClient } from "@supabase/supabase-js";

export type EnrollmentEventKind = "sent_to_door" | "fingerprint_started" | "fingerprint_enrolled" | "card_issued" | "re_sent" | "exit_fingerprint_enrolled";

/**
 * Note what happened to a person on a door, for the History shown on their record.
 * Fire and forget: a failure to write the note never blocks the real work. performedBy is a CRM
 * users.id, or null when the door or the system did it.
 */
export async function recordEnrollmentEvent(
  admin: SupabaseClient,
  e: { accessUserId: string; kind: EnrollmentEventKind; detail?: string | null; performedBy?: string | null; once?: boolean }
): Promise<void> {
  try {
    if (e.once) {
      // Callers that can run again (a poll and the cron both confirm a fingerprint) note it a single time.
      const { data: seen } = await admin.from("cosec_enrollment_events").select("id").eq("access_user_id", e.accessUserId).eq("kind", e.kind).limit(1);
      if (seen && seen.length > 0) return;
    }
    const { error } = await admin.from("cosec_enrollment_events").insert({
      access_user_id: e.accessUserId,
      kind: e.kind,
      detail: e.detail ?? null,
      performed_by: e.performedBy ?? null,
    });
    if (error) console.error(`[enrollment-events] could not record ${e.kind}:`, error.message);
  } catch (err) {
    // The note is a convenience; never let it break the enrollment it describes.
    console.error(`[enrollment-events] could not record ${e.kind}:`, err instanceof Error ? err.message : err);
  }
}

/** Same, when only the door and the door-side user ID are known (a row that was just upserted). */
export async function recordEnrollmentEventFor(
  admin: SupabaseClient,
  e: { deviceId: string; cosecUserId: string; kind: EnrollmentEventKind; detail?: string | null; performedBy?: string | null; once?: boolean }
): Promise<void> {
  const { data: row } = await admin
    .from("cosec_access_users")
    .select("id")
    .eq("device_id", e.deviceId)
    .eq("cosec_user_id", e.cosecUserId)
    .maybeSingle();
  if (row?.id) await recordEnrollmentEvent(admin, { accessUserId: row.id as string, kind: e.kind, detail: e.detail, performedBy: e.performedBy, once: e.once });
}

/** The CRM user id for a signed-in auth user (routes get the auth id from the session). */
export async function crmUserIdForAuth(admin: SupabaseClient, authId: string): Promise<string | null> {
  const { data } = await admin.from("users").select("id").eq("auth_id", authId).maybeSingle();
  return (data?.id as string | undefined) ?? null;
}
