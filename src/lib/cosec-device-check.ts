import type { SupabaseClient } from "@supabase/supabase-js";
import { deviceHasUser } from "@/lib/cosec";
import { reprovisionOnDevice } from "@/lib/cosec-reprovision";

export interface MissingPerson { access_user_id: string; cosec_user_id: string; user_type: string; name: string }
export interface DoorCheck {
  ok: boolean;
  error?: string;
  expected: number;
  missing: MissingPerson[];
}

type DeviceRow = { id: string; device_ip: string; device_port: number; device_password: string; supports_biometric?: boolean | null; supports_card?: boolean | null; supports_pin?: boolean | null };

async function loadDevice(admin: SupabaseClient, deviceId: string): Promise<DeviceRow | null> {
  const { data } = await admin.from("cosec_devices").select("*").eq("id", deviceId).maybeSingle();
  return (data as DeviceRow | null) ?? null;
}

/** Who the CRM expects on this door but the door itself does not hold. Reads the door's own user list. */
export async function checkDoor(admin: SupabaseClient, deviceId: string): Promise<DoorCheck & { rows: Record<string, unknown>[]; device: DeviceRow | null }> {
  const device = await loadDevice(admin, deviceId);
  if (!device) return { ok: false, error: "Door not found", expected: 0, missing: [], rows: [], device: null };

  const { data: rows } = await admin
    .from("cosec_access_users")
    .select("id, cosec_user_id, cosec_ref_id, user_type, entity_id, access_pin, valid_until, enrollment_status")
    .eq("device_id", deviceId)
    .in("user_type", ["member", "employee"])
    .not("enrollment_status", "in", "(deleted,blocked)");
  const expected = (rows ?? []) as Record<string, unknown>[];

  // Ask the door about each expected person. Some firmware cannot list its users, but every one
  // answers a lookup by ID (code 13 means it does not hold them).
  const target = { ip: device.device_ip, port: device.device_port, password: device.device_password };
  const absent: Record<string, unknown>[] = [];
  try {
    for (let i = 0; i < expected.length; i += 5) {
      const batch = expected.slice(i, i + 5);
      const held = await Promise.all(batch.map((r) => deviceHasUser(target, r.cosec_user_id as string)));
      batch.forEach((r, j) => { if (!held[j]) absent.push(r); });
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "The door did not answer", expected: expected.length, missing: [], rows: [], device };
  }

  // Names for the screen.
  const memberIds = absent.filter((r) => r.user_type === "member").map((r) => r.entity_id as string);
  const employeeIds = absent.filter((r) => r.user_type === "employee").map((r) => r.entity_id as string);
  const [m, e] = await Promise.all([
    memberIds.length ? admin.from("contract_members").select("id, name").in("id", memberIds) : { data: [] },
    employeeIds.length ? admin.from("employees").select("id, full_name").in("id", employeeIds) : { data: [] },
  ]);
  const names = new Map<string, string>([
    ...((m.data ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name] as [string, string]),
    ...((e.data ?? []) as { id: string; full_name: string }[]).map((x) => [x.id, x.full_name] as [string, string]),
  ]);
  const missing = absent.map((r) => ({
    access_user_id: r.id as string, cosec_user_id: r.cosec_user_id as string, user_type: r.user_type as string,
    name: names.get(r.entity_id as string) ?? "Unknown",
  }));
  return { ok: true, expected: expected.length, missing, rows: absent, device };
}

/** Put every missing person back on the door. Returns how many went back and the failures. */
export async function repairDoor(admin: SupabaseClient, deviceId: string) {
  const check = await checkDoor(admin, deviceId);
  if (!check.ok || !check.device) return { ok: false as const, error: check.error ?? "Door not found", repaired: 0, failed: [] as { name: string; error: string }[] };
  let repaired = 0;
  const failed: { name: string; error: string }[] = [];
  for (const row of check.rows) {
    const who = check.missing.find((x) => x.access_user_id === row.id)!;
    const err = await reprovisionOnDevice(admin, row as never, check.device);
    if (err) failed.push({ name: who.name, error: err }); else repaired++;
  }
  return { ok: true as const, repaired, failed };
}
