/**
 * Card read for staff enrollment, without holding a request open.
 *
 * Start opens a 60 second window on one device and clears any earlier tap. The page then
 * asks for status every few seconds; each ask makes one read of the reader. When a card
 * shows up it is saved on the staff record and set on every device that uses cards.
 * The window lives in staff_enrollment_events (kind card_read_started + data), so there is
 * no extra table.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { readCardOnce, setCardNumber, employeeCosecId } from "@/lib/cosec";
import { deviceCaps } from "@/lib/device-capabilities";
import { logAudit } from "@/lib/audit";
import { logEnrollmentEvent } from "@/lib/staff-enrollment";

export const CARD_WINDOW_SECONDS = 60;

interface DeviceRow {
  id: string;
  label: string | null;
  device_ip: string;
  device_port: number;
  device_password: string;
  is_enabled: boolean;
  supports_biometric?: boolean | null;
  supports_card?: boolean | null;
  supports_pin?: boolean | null;
}

const DEVICE_COLUMNS = "id, label, device_ip, device_port, device_password, is_enabled, supports_biometric, supports_card, supports_pin";

const one = <T>(v: T | T[] | null): T | null => (Array.isArray(v) ? (v[0] ?? null) : v);
const creds = (d: DeviceRow) => ({ ip: d.device_ip, port: d.device_port, password: d.device_password });

export type StartCardResult =
  | { ok: true; windowSeconds: number; expiresAt: string }
  | { ok: false; status: number; error: string };

export async function startCardRead(
  admin: SupabaseClient,
  enrollmentId: string,
  deviceId: string,
  performedBy: string
): Promise<StartCardResult> {
  const { data: enr } = await admin
    .from("staff_enrollments")
    .select("id, employee_id, pushed_at, cancelled_at")
    .eq("id", enrollmentId)
    .maybeSingle();
  if (!enr) return { ok: false, status: 404, error: "Enrollment not found" };
  if (enr.cancelled_at || !enr.pushed_at) return { ok: false, status: 422, error: "Push to the devices first" };

  const { data: target } = await admin
    .from("staff_enrollment_targets")
    .select(`state, device:cosec_devices(${DEVICE_COLUMNS})`)
    .eq("enrollment_id", enrollmentId)
    .eq("device_id", deviceId)
    .maybeSingle();
  const dev = target ? one(target.device as DeviceRow | DeviceRow[] | null) : null;
  if (!target || !dev) return { ok: false, status: 404, error: "That device is not part of this enrollment" };
  if (target.state !== "done") return { ok: false, status: 422, error: "The person is not on that device yet" };
  if (!dev.is_enabled) return { ok: false, status: 422, error: "That device is disabled" };
  if (!deviceCaps(dev).card) return { ok: false, status: 422, error: "Cards are switched off at this door" };

  const { data: access } = await admin
    .from("cosec_access_users")
    .select("enrollment_status")
    .eq("entity_id", enr.employee_id)
    .eq("device_id", deviceId)
    .eq("user_type", "employee")
    .neq("enrollment_status", "deleted")
    .maybeSingle();
  if (access?.enrollment_status === "blocked") {
    return { ok: false, status: 422, error: "This person's access is suspended. Restore it first." };
  }

  // Discard a tap that happened before this window; it is not the card we are waiting for.
  try {
    await readCardOnce(creds(dev));
  } catch (err) {
    return { ok: false, status: 422, error: `Cannot reach the device: ${err instanceof Error ? err.message : "no answer"}` };
  }

  const expiresAt = new Date(Date.now() + CARD_WINDOW_SECONDS * 1000).toISOString();
  await admin.from("staff_enrollment_events").insert({
    enrollment_id: enrollmentId,
    device_id: deviceId,
    kind: "card_read_started",
    detail: `Card read started on ${dev.label ?? "device"} (${CARD_WINDOW_SECONDS} s)`,
    data: { device_id: deviceId, expires_at: expiresAt },
    created_by: performedBy,
  });
  return { ok: true, windowSeconds: CARD_WINDOW_SECONDS, expiresAt };
}

export type CardStatus =
  | { state: "idle" }
  | { state: "waiting"; remainingSeconds: number; deviceError?: string }
  | { state: "saved"; cardLast4: string; devicesSet: number; devicesFailed: string[] }
  | { state: "expired" }
  | { state: "error"; error: string };

export async function checkCardRead(admin: SupabaseClient, enrollmentId: string, performedBy: string | null): Promise<CardStatus> {
  const { data: events } = await admin
    .from("staff_enrollment_events")
    .select("kind, data, device_id, created_at")
    .eq("enrollment_id", enrollmentId)
    .in("kind", ["card_read_started", "card_saved", "card_read_expired"])
    .order("created_at", { ascending: false })
    .limit(1);
  const latest = events?.[0];
  if (!latest || latest.kind !== "card_read_started") return { state: "idle" };

  const data = (latest.data ?? {}) as { device_id?: string; expires_at?: string };
  const remaining = Math.ceil((new Date(data.expires_at ?? 0).getTime() - Date.now()) / 1000);
  if (remaining <= 0) {
    await logEnrollmentEvent(admin, enrollmentId, "card_read_expired", "No card was tapped in time", { deviceId: data.device_id ?? null });
    return { state: "expired" };
  }

  const { data: dev } = await admin
    .from("cosec_devices")
    .select(DEVICE_COLUMNS)
    .eq("id", data.device_id ?? "")
    .maybeSingle();
  if (!dev) return { state: "error", error: "Device not found" };

  let card;
  try {
    card = await readCardOnce(creds(dev as DeviceRow));
  } catch (err) {
    // A missed poll is not the end of the window; say so and keep waiting.
    return { state: "waiting", remainingSeconds: remaining, deviceError: err instanceof Error ? err.message : "Cannot reach the device" };
  }
  if (!card) return { state: "waiting", remainingSeconds: remaining };

  const applied = await applyCardToEmployee(admin, enrollmentId, card.cardNumber, performedBy);
  if (!applied.ok) {
    await logEnrollmentEvent(admin, enrollmentId, "card_read_expired", `Card not saved: ${applied.error}`, { deviceId: data.device_id ?? null });
    return { state: "error", error: applied.error };
  }
  return { state: "saved", cardLast4: card.cardNumber.slice(-4), devicesSet: applied.set, devicesFailed: applied.failed };
}

/**
 * Save the card on the staff record and set it on every device that uses cards. A device that
 * cannot be reached is put back to 'failed' so the retry pushes the person again, card included.
 */
export async function applyCardToEmployee(
  admin: SupabaseClient,
  enrollmentId: string,
  cardNumber: string,
  performedBy: string | null
): Promise<{ ok: true; set: number; failed: string[] } | { ok: false; error: string }> {
  const { data: enr } = await admin.from("staff_enrollments").select("employee_id").eq("id", enrollmentId).maybeSingle();
  if (!enr) return { ok: false, error: "Enrollment not found" };
  const now = new Date().toISOString();

  const { error: upErr } = await admin.from("employees").update({ nfc_card_number: cardNumber, updated_at: now }).eq("id", enr.employee_id);
  if (upErr) {
    if (upErr.code === "23505") {
      const { data: holder } = await admin.from("employees").select("full_name").eq("nfc_card_number", cardNumber).maybeSingle();
      return { ok: false, error: `This card is already assigned to ${holder?.full_name ?? "another person"}` };
    }
    return { ok: false, error: upErr.message };
  }

  const { data: rows } = await admin
    .from("cosec_access_users")
    .select(`id, device_id, enrollment_status, device:cosec_devices(${DEVICE_COLUMNS})`)
    .eq("entity_id", enr.employee_id)
    .eq("user_type", "employee")
    .neq("enrollment_status", "deleted");

  const cosecUserId = employeeCosecId(enr.employee_id);
  const failed: string[] = [];
  let set = 0;
  await Promise.all(
    (rows ?? []).map(async (row) => {
      const dev = one(row.device as DeviceRow | DeviceRow[] | null);
      if (!dev || !deviceCaps(dev).card) return;
      try {
        await setCardNumber(creds(dev), cosecUserId, cardNumber);
      } catch (err) {
        failed.push(dev.label ?? "device");
        await admin
          .from("staff_enrollment_targets")
          .update({ state: "failed", last_error: `Card could not be set: ${err instanceof Error ? err.message : "device error"}` })
          .eq("enrollment_id", enrollmentId)
          .eq("device_id", row.device_id);
        return;
      }
      set++;
      const s = row.enrollment_status as string;
      const status = s === "blocked" ? "blocked" : s === "biometric_enrolled" || s === "fully_enrolled" ? "fully_enrolled" : "card_enrolled";
      await admin
        .from("cosec_access_users")
        .update({ nfc_card_number: cardNumber, enrollment_status: status, card_enrolled_at: now, updated_at: now })
        .eq("id", row.id);
    })
  );

  await logEnrollmentEvent(
    admin, enrollmentId, "card_saved",
    `Card ending ${cardNumber.slice(-4)} saved and set on ${set} device(s)${failed.length ? `; ${failed.join(", ")} will be retried` : ""}`,
    { createdBy: performedBy }
  );
  logAudit(admin, {
    entityType: "employee",
    entityId: enr.employee_id,
    action: "update",
    performedBy,
    changes: { nfc_card_number: { old: null, new: `…${cardNumber.slice(-4)}` }, propagated_to_devices: { old: null, new: set } },
  });
  return { ok: true, set, failed };
}
