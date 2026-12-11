import type { SupabaseClient } from "@supabase/supabase-js";
import { setUserActive, type CosecDevice } from "@/lib/cosec";

/**
 * Block / unblock on a door, remembering what the door has not received yet.
 * Migration 00813 not applied: the device call still runs, nothing is queued.
 */

export type DoorChange = { synced: boolean; queued: boolean; error: string | null };

/** The door answered and refused (bad request, wrong password) versus never answered. Only the latter is worth waiting for. */
export function isDoorUnreachable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return !/^COSEC (HTTP|error)/.test(msg);
}

async function markPending(admin: SupabaseClient, rowId: string, active: boolean): Promise<boolean> {
  const { error } = await admin
    .from("cosec_access_users")
    .update({ device_sync_pending_at: new Date().toISOString(), device_sync_active: active })
    .eq("id", rowId);
  if (error) console.error("[door-sync] could not queue change:", error.message);
  return !error;
}

async function clearPending(admin: SupabaseClient, rowId: string): Promise<void> {
  // Best effort: before the migration the columns do not exist and there is nothing to clear.
  await admin.from("cosec_access_users").update({ device_sync_pending_at: null, device_sync_active: null }).eq("id", rowId);
}

/**
 * Apply a block (active=false) or unblock (active=true) now, or queue it.
 * queueRejected: also queue when the door answered with an error (revocations, where
 * giving up would leave someone with access).
 */
export async function applyDoorChange(
  admin: SupabaseClient,
  args: { rowId: string; device: CosecDevice; cosecUserId: string; active: boolean; queueRejected?: boolean }
): Promise<DoorChange> {
  try {
    await setUserActive(args.device, args.cosecUserId, args.active);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const queue = args.queueRejected || isDoorUnreachable(err);
    const queued = queue ? await markPending(admin, args.rowId, args.active) : false;
    return { synced: false, queued, error };
  }
  await clearPending(admin, args.rowId);
  return { synced: true, queued: false, error: null };
}

type PendingRow = {
  id: string;
  device_id: string;
  cosec_user_id: string;
  enrollment_status: string;
  device_sync_active: boolean | null;
};

/** True when a later action replaced the queued one, so replaying it would be wrong. */
export function isSuperseded(row: { enrollment_status: string; device_sync_active: boolean | null }): boolean {
  if (row.device_sync_active === null) return true;
  if (row.enrollment_status === "deleted") return true;
  const blocked = row.enrollment_status === "blocked";
  return row.device_sync_active ? blocked : !blocked;
}

/** Cron: replay queued changes on doors that answered this run. */
export async function retryPendingDoorChanges(
  admin: SupabaseClient,
  unreachableDeviceIds: Set<string>
): Promise<{ applied: number; stillPending: number }> {
  const { data, error } = await admin
    .from("cosec_access_users")
    .select("id, device_id, cosec_user_id, enrollment_status, device_sync_active")
    .not("device_sync_pending_at", "is", null)
    .order("device_sync_pending_at")
    .limit(100);
  if (error || !data?.length) return { applied: 0, stillPending: 0 };
  const rows = data as PendingRow[];

  const { data: devices } = await admin
    .from("cosec_devices")
    .select("id, device_ip, device_port, device_password, is_enabled")
    .in("id", [...new Set(rows.map((r) => r.device_id))]);
  const byId = new Map((devices ?? []).map((d) => [d.id as string, d]));

  let applied = 0;
  let stillPending = 0;
  const down = new Set(unreachableDeviceIds);
  // One at a time: these readers are small devices.
  for (const row of rows) {
    if (isSuperseded(row)) {
      await clearPending(admin, row.id);
      continue;
    }
    const dev = byId.get(row.device_id);
    if (!dev || !dev.is_enabled || down.has(row.device_id)) {
      stillPending++;
      continue;
    }
    try {
      await setUserActive(
        { ip: dev.device_ip, port: dev.device_port, password: dev.device_password },
        row.cosec_user_id,
        row.device_sync_active as boolean
      );
      await clearPending(admin, row.id);
      applied++;
    } catch (err) {
      console.error("[door-sync] retry failed:", err instanceof Error ? err.message : err);
      if (isDoorUnreachable(err)) down.add(row.device_id);
      stillPending++;
    }
  }
  return { applied, stillPending };
}
