import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { employeeRefIdCandidates } from "@/lib/cosec";
import { logAudit } from "@/lib/audit";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";

const createSchema = z.object({
  full_name:   z.string().min(1),
  phone:       z.string().nullable().optional(),
  email:       z.string().email().nullable().optional(),
  department:  z.string().nullable().optional(),
  designation: z.string().nullable().optional(),
  location_id: z.string().uuid().nullable().optional(),
  // Optional: create the staff record already linked to this CRM user.
  crm_user_id: z.string().uuid().nullable().optional(),
});

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data, error } = await supabase
    .from("employees")
    .select("*, location:locations(id, name)")
    .order("full_name");

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ data });
}

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();

  const { data: currentUser } = await admin
    .from("users")
    .select("role")
    .eq("auth_id", user.id)
    .single();

  if (!currentUser || !["admin", "manager", "office_admin", "floor_manager"].includes(currentUser.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const parsed = createSchema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });

  if (parsed.data.crm_user_id) {
    const { data: crmUser } = await admin.from("users").select("id").eq("id", parsed.data.crm_user_id).single();
    if (!crmUser) return NextResponse.json({ error: "CRM user not found" }, { status: 404 });
  }

  // Only send crm_user_id when a link is requested, so creating a plain staff record
  // does not depend on the column existing (migration 00802).
  const { crm_user_id: linkUserId, ...fields } = parsed.data;
  const { data: emp, error } = await admin
    .from("employees")
    .insert(linkUserId ? { ...fields, crm_user_id: linkUserId } : fields)
    .select()
    .single();

  if (error) {
    if (error.code === "23505" && parsed.data.crm_user_id) {
      return NextResponse.json({ error: "That CRM user is already linked to another employee" }, { status: 409 });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // cosec_ref_id is normally assigned by the column default (migration 00800). If the
  // database does not have that default yet, assign it here, retrying on a clash.
  if (!emp.cosec_ref_id) {
    let assigned: number | null = null;
    for (const candidate of employeeRefIdCandidates(emp.id)) {
      const { error: refErr } = await admin
        .from("employees")
        .update({ cosec_ref_id: candidate })
        .eq("id", emp.id);
      if (!refErr) { assigned = candidate; break; }
    }
    if (assigned === null) {
      return NextResponse.json({ error: "Employee saved but no device ref ID could be assigned" }, { status: 500 });
    }
    emp.cosec_ref_id = assigned;
  }

  logAudit(admin, {
    entityType: "employee",
    entityId: emp.id,
    action: "create",
    performedBy: user.id,
    changes: { created: { old: null, new: emp.full_name } },
  });

  return NextResponse.json(emp, { status: 201 });
}
