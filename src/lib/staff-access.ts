/**
 * Door-device access for staff (employees) that follows the CRM.
 *
 * When a CRM user who is linked to a staff record is deactivated, their access
 * is suspended on every device; reactivating restores it. "Suspend" means
 * user-active=0 on the device: reversible, never a delete.
 *
 * A device that cannot be reached at that moment is not forgotten: the row is
 * marked suspend_pending_at and the events cron retries it until it works.
 * Reactivation only undoes suspensions this module made (blocked_reason =
 * 'crm_user_inactive'); a manual block-user is never lifted by it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { setUserActive } from "@/lib/cosec";
import { logAudit } from "@/lib/audit";

interface DeviceCreds {
  label: string | null;
  device_ip: string;
  device_port: number;
  device_password: string;
}

interface AccessRow {
  id: string;
  cosec_user_id: string;
  enrollment_status: string;
  biometric_enrolled_at: string | null;
  card_enrolled_at: string | null;
  blocked_reason: string | null;
  suspend_pending_at: string | null;
  device: DeviceCreds | DeviceCreds[] | null;
}

export interface AccessActionResult {
  done: number;
  failed: { device: string; error: string }[];
}

const ROW_COLUMNS =
  "id, cosec_user_id, enrollment_status, biometric_enrolled_at, card_enrolled_at, blocked_reason, suspend_pending_at, " +
  "device:cosec_devices(label, device_ip, device_port, device_password)";

function deviceOf(row: AccessRow): DeviceCreds | null {
  return Array.isArray(row.device) ? (row.device[0] ?? null) : row.device;
}

function creds(d: DeviceCreds) {
  return { ip: d.device_ip, port: d.device_port, password: d.device_password };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : "Device error";
}

/** The status a blocked row goes back to, from what was recorded before it was blocked. */
export function restoredStatus(row: Pick<AccessRow, "biometric_enrolled_at" | "card_enrolled_at">): string {
  if (row.biometric_enrolled_at && row.card_enrolled_at) return "fully_enrolled";
  if (row.biometric_enrolled_at) return "biometric_enrolled";
  if (row.card_enrolled_at) return "card_enrolled";
  return "provisioned";
}

async function loadRows(admin: SupabaseClient, employeeId: string): Promise<AccessRow[]> {
  const { data } = await admin
    .from("cosec_access_users")
    .select(ROW_COLUMNS)
    .eq("entity_id", employeeId)
    .eq("user_type", "employee")
    .neq("enrollment_status", "deleted");
  return (data ?? []) as unknown as AccessRow[];
}

async function suspendRow(admin: SupabaseClient, row: AccessRow): Promise<string | null> {
  const dev = deviceOf(row);
  const now = new Date().toISOString();
  try {
    if (!dev) throw new Error("Device record missing");
    await setUserActive(creds(dev), row.cosec_user_id, false);
  } catch (err) {
    // Wanted but not done: keep it visible and let the cron retry.
    if (!row.suspend_pending_at) {
      await admin.from("cosec_access_users").update({ suspend_pending_at: now, updated_at: now }).eq("id", row.id);
    }
    return errorText(err);
  }
  await admin
    .from("cosec_access_users")
    .update({
      enrollment_status: "blocked",
      blocked_at: now,
      blocked_reason: "crm_user_inactive",
      suspend_pending_at: null,
      updated_at: now,
    })
    .eq("id", row.id);
  return null;
}

/** Suspend a staff member on every device they are on. */
export async function suspendEmployeeAccess(
  admin: SupabaseClient,
  employeeId: string,
  performedBy: string | null
): Promise<AccessActionResult> {
  const rows = (await loadRows(admin, employeeId)).filter((r) => r.enrollment_status !== "blocked");
  const outcomes = await Promise.all(rows.map(async (r) => ({ row: r, error: await suspendRow(admin, r) })));

  const failed = outcomes
    .filter((o) => o.error)
    .map((o) => ({ device: deviceOf(o.row)?.label ?? "device", error: o.error as string }));
  const done = outcomes.length - failed.length;

  if (rows.length > 0) {
    logAudit(admin, {
      entityType: "employee",
      entityId: employeeId,
      action: "disable",
      performedBy,
      changes: {
        device_access: {
          old: "active",
          new: failed.length ? `suspended on ${done}, pending on ${failed.length}` : `suspended on ${done}`,
        },
      },
    });
  }
  return { done, failed };
}

/** Undo only the suspensions the CRM made. */
export async function restoreEmployeeAccess(
  admin: SupabaseClient,
  employeeId: string,
  performedBy: string | null
): Promise<AccessActionResult> {
  const rows = (await loadRows(admin, employeeId)).filter(
    (r) => r.blocked_reason === "crm_user_inactive" || !!r.suspend_pending_at
  );

  const outcomes = await Promise.all(
    rows.map(async (row) => {
      const dev = deviceOf(row);
      const now = new Date().toISOString();
      const suspended = row.enrollment_status === "blocked";
      try {
        if (!dev) throw new Error("Device record missing");
        await setUserActive(creds(dev), row.cosec_user_id, true);
      } catch (err) {
        // A pending row was never confirmed suspended, so it can always be cleared.
        if (!suspended) {
          await admin.from("cosec_access_users").update({ suspend_pending_at: null, updated_at: now }).eq("id", row.id);
        }
        return suspended ? { device: dev?.label ?? "device", error: errorText(err) } : null;
      }
      await admin
        .from("cosec_access_users")
        .update({
          enrollment_status: suspended ? restoredStatus(row) : row.enrollment_status,
          blocked_at: null,
          blocked_reason: null,
          suspend_pending_at: null,
          updated_at: now,
        })
        .eq("id", row.id);
      return null;
    })
  );

  const failed = outcomes.filter((o): o is { device: string; error: string } => !!o);
  const done = rows.length - failed.length;
  if (rows.length > 0) {
    logAudit(admin, {
      entityType: "employee",
      entityId: employeeId,
      action: "enable",
      performedBy,
      changes: { device_access: { old: "suspended", new: failed.length ? `restored on ${done}, ${failed.length} failed` : `restored on ${done}` } },
    });
  }
  return { done, failed };
}

/**
 * Call after a CRM user's is_active changes. Does nothing (returns null) when
 * the user is not linked to a staff record.
 */
export async function applyUserActiveChange(
  admin: SupabaseClient,
  userId: string,
  isActive: boolean,
  performedBy: string | null
): Promise<(AccessActionResult & { employeeId: string; action: "suspended" | "restored" }) | null> {
  const { data: emp } = await admin.from("employees").select("id").eq("crm_user_id", userId).maybeSingle();
  if (!emp) return null;
  const result = isActive
    ? await restoreEmployeeAccess(admin, emp.id, performedBy)
    : await suspendEmployeeAccess(admin, emp.id, performedBy);
  return { ...result, employeeId: emp.id, action: isActive ? "restored" : "suspended" };
}

/**
 * Retry suspensions a device missed. Only retries while the linked user is still
 * inactive; if they were reactivated or unlinked meanwhile, the pending mark is cleared.
 */
export async function retryPendingSuspensions(admin: SupabaseClient): Promise<{ retried: number; stillFailing: number }> {
  const { data } = await admin
    .from("cosec_access_users")
    .select(ROW_COLUMNS + ", entity_id")
    .eq("user_type", "employee")
    .not("suspend_pending_at", "is", null)
    .neq("enrollment_status", "blocked")
    .neq("enrollment_status", "deleted");
  const rows = (data ?? []) as unknown as (AccessRow & { entity_id: string })[];
  if (rows.length === 0) return { retried: 0, stillFailing: 0 };

  const empIds = [...new Set(rows.map((r) => r.entity_id))];
  const { data: emps } = await admin.from("employees").select("id, crm_user_id").in("id", empIds);
  const userIds = (emps ?? []).map((e) => e.crm_user_id).filter(Boolean) as string[];
  const { data: users } = userIds.length
    ? await admin.from("users").select("id, is_active").in("id", userIds)
    : { data: [] as { id: string; is_active: boolean }[] };

  const inactiveUser = new Set((users ?? []).filter((u) => !u.is_active).map((u) => u.id));
  const shouldSuspend = new Set((emps ?? []).filter((e) => e.crm_user_id && inactiveUser.has(e.crm_user_id)).map((e) => e.id));

  let retried = 0;
  let stillFailing = 0;
  await Promise.all(
    rows.map(async (row) => {
      if (!shouldSuspend.has(row.entity_id)) {
        await admin
          .from("cosec_access_users")
          .update({ suspend_pending_at: null, updated_at: new Date().toISOString() })
          .eq("id", row.id);
        return;
      }
      retried++;
      if (await suspendRow(admin, row)) stillFailing++;
    })
  );
  return { retried, stillFailing };
}
