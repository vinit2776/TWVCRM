import type { SupabaseClient } from "@supabase/supabase-js";
import { provisionUser } from "@/lib/cosec";
import { recordEnrollmentEvent } from "@/lib/enrollment-events";
import { provisionFlags, type DeviceCapabilityFlags } from "@/lib/device-capabilities";

/** The door answered "device code 13": it holds no user with that ID (never saved, or wiped since). */
export function isMissingUserError(err: unknown): boolean {
  return err instanceof Error && err.message.includes("(device code 13)");
}

interface AccessRow {
  id: string;
  cosec_user_id: string;
  cosec_ref_id: number;
  user_type: string;
  entity_id: string;
  access_pin: string | null;
  valid_until: string | null;
}

type Device = DeviceCapabilityFlags & { device_ip: string; device_port: number; device_password: string };

/**
 * Put a person back on a door the CRM thinks they are already on. Used when the door has lost
 * its user table (reset, replaced controller): the CRM row says "provisioned" but the door says
 * it has never heard of the ID. Returns an error message, or null when the person is back on.
 */
export async function reprovisionOnDevice(admin: SupabaseClient, row: AccessRow, dev: Device): Promise<string | null> {
  let name = "";
  let validUntil: Date | undefined = row.valid_until ? new Date(row.valid_until) : undefined;
  let userActive = false; // stays inactive until a fingerprint is recorded, as when first provisioned
  let byPassFinger: boolean | undefined;

  if (row.user_type === "member") {
    const { data: m } = await admin.from("contract_members").select("name, contract_id").eq("id", row.entity_id).maybeSingle();
    if (!m) return "Member not found";
    name = m.name as string;
    if (!validUntil && m.contract_id) {
      const { data: c } = await admin.from("contracts").select("end_date").eq("id", m.contract_id).maybeSingle();
      if (c?.end_date) validUntil = new Date(c.end_date as string);
    }
  } else if (row.user_type === "employee") {
    const { data: e } = await admin.from("employees").select("full_name, crm_user_id").eq("id", row.entity_id).maybeSingle();
    if (!e) return "Employee not found";
    name = e.full_name as string;
    byPassFinger = true;
    userActive = true;
    if (e.crm_user_id) {
      const { data: u } = await admin.from("users").select("is_active").eq("id", e.crm_user_id).maybeSingle();
      if (u && u.is_active === false) userActive = false;
    }
  } else {
    return "Only members and staff can be re-sent to a door from here";
  }

  const flags = provisionFlags(dev);
  try {
    await provisionUser(
      { ip: dev.device_ip, port: dev.device_port, password: dev.device_password },
      {
        cosecUserId: row.cosec_user_id,
        cosecRefId: row.cosec_ref_id,
        name: name.slice(0, 15),
        userActive,
        validUntil,
        pin: flags.pin && row.access_pin ? row.access_pin : undefined,
        selfEnrollmentEnable: flags.selfEnrollmentEnable,
        byPassFinger,
      }
    );
  } catch (err) {
    return err instanceof Error ? err.message : "Could not put the person back on the door";
  }
  await admin
    .from("cosec_access_users")
    .update({ provisioned_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq("id", row.id);
  await recordEnrollmentEvent(admin, { accessUserId: row.id, kind: "re_sent", detail: "The door had lost them; sent again" });
  return null;
}
