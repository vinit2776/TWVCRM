/**
 * Create a staff record (employees row). Shared by Admin > Employees and Staff
 * Enrollment so both assign the device ref ID and the optional CRM link the same way.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { employeeRefIdCandidates } from "@/lib/cosec";

export interface NewEmployeeFields {
  full_name: string;
  phone?: string | null;
  email?: string | null;
  department?: string | null;
  designation?: string | null;
  location_id?: string | null;
  crm_user_id?: string | null;
}

export type CreateEmployeeResult =
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  | { ok: true; employee: any }
  | { ok: false; status: number; error: string };

export async function createEmployeeRecord(admin: SupabaseClient, input: NewEmployeeFields): Promise<CreateEmployeeResult> {
  const { crm_user_id: linkUserId, ...fields } = input;

  if (linkUserId) {
    const { data: crmUser } = await admin.from("users").select("id").eq("id", linkUserId).single();
    if (!crmUser) return { ok: false, status: 404, error: "CRM user not found" };
  }

  // Only send crm_user_id when a link is requested, so creating a plain staff record
  // does not depend on the column existing (migration 00802).
  const { data: emp, error } = await admin
    .from("employees")
    .insert(linkUserId ? { ...fields, crm_user_id: linkUserId } : fields)
    .select()
    .single();

  if (error) {
    if (error.code === "23505" && linkUserId) {
      return { ok: false, status: 409, error: "That CRM user is already linked to another employee" };
    }
    return { ok: false, status: 500, error: error.message };
  }

  // cosec_ref_id is normally assigned by the column default (migration 00800). If the
  // database does not have that default yet, assign it here, retrying on a clash.
  if (!emp.cosec_ref_id) {
    let assigned: number | null = null;
    for (const candidate of employeeRefIdCandidates(emp.id)) {
      const { error: refErr } = await admin.from("employees").update({ cosec_ref_id: candidate }).eq("id", emp.id);
      if (!refErr) { assigned = candidate; break; }
    }
    if (assigned === null) {
      return { ok: false, status: 500, error: "Employee saved but no device ref ID could be assigned" };
    }
    emp.cosec_ref_id = assigned;
  }
  return { ok: true, employee: emp };
}
