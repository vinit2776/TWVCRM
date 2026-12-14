/**
 * Provision a contract member on every entry-point COSEC device at the
 * contract's location and email them their enrollment PIN.
 *
 * This is the "issue door access" step. It used to run inline when a member
 * was added; it is now its own action so a person can be recorded first and
 * have access issued afterwards. It sends a real email, so only call it from an
 * explicit user action (or the legacy add-member route, which always did).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { provisionUser, memberCosecId, uuidToRefId, generatePin } from "@/lib/cosec";
import { sendDoorPinEmail, type DoorPinEmailResult } from "@/lib/door-pin-email";
import { FRESH_DOOR_RECORD_RESET } from "@/lib/contract-people";
import { deviceCaps, pinPlan, provisionFlags } from "@/lib/device-capabilities";

export interface ProvisionDoorResult {
  /** Devices at the location that were tried. 0 means there is nothing to provision on. */
  devices: number;
  /** Devices the member was actually provisioned on. */
  provisioned: number;
  /** Whether the PIN email went out; when not, says why so staff can fix it. */
  pinEmail: DoorPinEmailResult | null;
}

export async function provisionMemberDoor(
  admin: SupabaseClient,
  contract: { id: string; location_id: string | null; end_date: string | null },
  member: { id: string; name: string; email: string | null },
  issuedBy: string | null = null
): Promise<ProvisionDoorResult> {
  if (!contract.location_id) return { devices: 0, provisioned: 0, pinEmail: null };

  const { data: devices } = await admin
    .from("cosec_devices")
    // select("*"): supports_card / supports_pin may not exist until their migration is applied.
    .select("*")
    .eq("location_id", contract.location_id)
    .eq("is_enabled", true)
    .eq("device_category", "entry_point"); // business_centre devices (conference/meeting rooms) are excluded

  if (!devices || devices.length === 0) return { devices: 0, provisioned: 0, pinEmail: null };

  const cosecUserId = memberCosecId(member.id);
  const cosecRefId = uuidToRefId(member.id, 1, 49999);
  // One PIN is shared by every door the person is on, so it is only issued when at least one
  // of them has a keypad. A door with no keypad (no display) gets no PIN at all.
  const plan = pinPlan(devices);
  const pin = plan.issuePin ? generatePin() : null;
  const validUntil = contract.end_date ? new Date(contract.end_date) : undefined;
  const now = new Date().toISOString();

  const results = await Promise.allSettled(
    devices.map(async (dev) => {
      const flags = provisionFlags(dev);
      await provisionUser(
        { ip: dev.device_ip, port: dev.device_port, password: dev.device_password },
        {
          cosecUserId,
          cosecRefId,
          name: member.name.slice(0, 15),
          userActive: false,
          validUntil,
          pin: flags.pin && pin ? pin : undefined,
          selfEnrollmentEnable: flags.selfEnrollmentEnable,
        }
      );
      await admin.from("cosec_access_users").upsert(
        {
          device_id: dev.id,
          cosec_user_id: cosecUserId,
          cosec_ref_id: cosecRefId,
          user_type: "member",
          entity_id: member.id,
          enrollment_status: "provisioned",
          access_pin: flags.pin ? pin : null,
          valid_until: contract.end_date ?? null,
          provisioned_at: now,
          updated_at: now,
          ...FRESH_DOOR_RECORD_RESET,
        },
        { onConflict: "device_id,cosec_user_id" }
      );
    })
  );
  results.forEach((r, i) => {
    if (r.status === "rejected") console.error(`[member-door] provision failed on device ${devices[i].id}:`, r.reason);
  });

  const provisioned = results.filter((r) => r.status === "fulfilled").length;
  // Email the PIN only if one was issued and a keypad door took it. Wording depends on the reader:
  // on a fingerprint reader the PIN starts the fingerprint set-up; on a card-only reader it is the
  // way in until the member's card is issued. Doors with no keypad are named so the person knows
  // the PIN does not work there.
  const okDoors = devices.filter((_, i) => results[i].status === "fulfilled");
  const okPinDoors = okDoors.filter((d) => deviceCaps(d).pin);
  const noPinDoors = okDoors.filter((d) => !deviceCaps(d).pin).map((d) => (d.label as string | null) ?? "a door");
  const onBiometricReader = okPinDoors.some((d) => deviceCaps(d).fingerprint);
  const pinEmail = pin && okPinDoors.length > 0
    ? await sendDoorPinEmail({
        to: member.email, name: member.name, pin, purpose: onBiometricReader ? "enrollment" : "fallback", noPinDoors,
        record: { admin, contractId: contract.id, memberId: member.id, performedBy: issuedBy, validUntil: contract.end_date },
      })
    : null;

  return { devices: devices.length, provisioned, pinEmail };
}
