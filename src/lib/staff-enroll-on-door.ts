import type { SupabaseClient } from "@supabase/supabase-js";
import { createEmployeeRecord, type NewEmployeeFields } from "@/lib/employee-record";
import { logEnrollmentEvent, pushEnrollment } from "@/lib/staff-enrollment";

export type WhoInput =
  | { employee_id: string }
  | { crm_user_id: string }
  | { new_employee: NewEmployeeFields };

export type OnDoorResult =
  | { ok: true; enrollmentId: string; employeeId: string; added: number; failed: { label: string; error: string }[] }
  | { ok: false; status: number; error: string };

/**
 * Enroll one person on one door (and, if asked, the other entry doors at the same location).
 * The person can be an existing employee, a CRM user (a staff record is created for them on the
 * spot, linked to the login) or someone new. A person who already has a live enrollment gets the
 * door added to it, so each person keeps a single record across all their doors. Pressing it again
 * for a door they are already on does nothing new.
 */
export async function enrollPersonOnDoor(
  admin: SupabaseClient,
  input: { deviceId: string; alsoAtLocation: boolean; who: WhoInput; userId: string }
): Promise<OnDoorResult> {
  const { data: door } = await admin
    .from("cosec_devices")
    .select("id, location_id, is_enabled, device_category")
    .eq("id", input.deviceId)
    .maybeSingle();
  if (!door || !door.is_enabled || door.device_category !== "entry_point") {
    return { ok: false, status: 400, error: "That door is not an enabled entry point" };
  }
  let deviceIds = [door.id as string];
  if (input.alsoAtLocation && door.location_id) {
    const { data: same } = await admin
      .from("cosec_devices")
      .select("id")
      .eq("location_id", door.location_id)
      .eq("is_enabled", true)
      .eq("device_category", "entry_point");
    deviceIds = [...new Set([door.id as string, ...(same ?? []).map((d) => d.id as string)])];
  }

  // Resolve the person.
  let employeeId: string;
  let createdEmployee = false;
  const who = input.who;
  if ("employee_id" in who) {
    const { data: emp } = await admin.from("employees").select("id, is_active").eq("id", who.employee_id).maybeSingle();
    if (!emp) return { ok: false, status: 404, error: "Employee not found" };
    if (!emp.is_active) return { ok: false, status: 400, error: "Employee is inactive" };
    employeeId = emp.id as string;
  } else if ("crm_user_id" in who) {
    const { data: linked } = await admin.from("employees").select("id, is_active").eq("crm_user_id", who.crm_user_id).maybeSingle();
    if (linked) {
      if (!linked.is_active) return { ok: false, status: 400, error: "This person's staff record is inactive" };
      employeeId = linked.id as string;
    } else {
      const { data: u } = await admin.from("users").select("id, full_name, email, phone").eq("id", who.crm_user_id).maybeSingle();
      if (!u) return { ok: false, status: 404, error: "CRM user not found" };
      const created = await createEmployeeRecord(admin, {
        full_name: u.full_name as string, email: (u.email as string | null) ?? null, phone: (u.phone as string | null) ?? null,
        crm_user_id: u.id as string,
      });
      if (!created.ok) return { ok: false, status: created.status, error: created.error };
      employeeId = created.employee.id as string;
      createdEmployee = true;
    }
  } else {
    const created = await createEmployeeRecord(admin, who.new_employee);
    if (!created.ok) return { ok: false, status: created.status, error: created.error };
    employeeId = created.employee.id as string;
    createdEmployee = true;
  }

  // One live enrollment per person: reuse it, or start one.
  const { data: live } = await admin.from("staff_enrollments").select("id").eq("employee_id", employeeId).is("cancelled_at", null).maybeSingle();
  let enrollmentId = live?.id as string | undefined;
  if (!enrollmentId) {
    const { data: def } = await admin.from("employee_access_profiles").select("id").eq("is_default", true).maybeSingle();
    const { data: enr, error } = await admin
      .from("staff_enrollments")
      .insert({ employee_id: employeeId, access_profile_id: def?.id ?? null, valid_until: null, created_by: input.userId })
      .select("id")
      .single();
    if (error || !enr) {
      if (createdEmployee) await admin.from("employees").delete().eq("id", employeeId);
      return { ok: false, status: 500, error: error?.message ?? "Could not create the enrollment" };
    }
    enrollmentId = enr.id as string;
    await logEnrollmentEvent(admin, enrollmentId, "created", "Started from a door page", { createdBy: input.userId });
  }

  const enrId: string = enrollmentId;
  const { data: have } = await admin.from("staff_enrollment_targets").select("device_id").eq("enrollment_id", enrId);
  const haveSet = new Set((have ?? []).map((t) => t.device_id as string));
  const fresh = deviceIds.filter((id) => !haveSet.has(id));
  if (fresh.length > 0) {
    const { error: tErr } = await admin
      .from("staff_enrollment_targets")
      .insert(fresh.map((device_id) => ({ enrollment_id: enrId, device_id, state: "pending" })));
    if (tErr) return { ok: false, status: 500, error: tErr.message };
    await logEnrollmentEvent(admin, enrId, "door_added", `Added ${fresh.length} door(s) from a door page`, { createdBy: input.userId });
  }

  // Send to the requested doors now; a door that is offline is retried by the cron.
  const pushed = await pushEnrollment(admin, enrId, { deviceIds, manual: true, performedBy: input.userId });
  if (!pushed.ok) return { ok: false, status: 422, error: pushed.error ?? "Could not send to the door" };
  return { ok: true, enrollmentId: enrId, employeeId, added: fresh.length, failed: pushed.failed };
}
