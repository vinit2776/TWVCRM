import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";

const MANAGE_ROLES = ["admin", "manager", "office_admin", "floor_manager"];
const linkSchema = z.object({ user_id: z.string().uuid() });

async function authorize() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };

  const admin = createAdminClient();
  const { data: me } = await admin.from("users").select("id, role, is_active").eq("auth_id", user.id).single();
  if (!me || !me.is_active || !MANAGE_ROLES.includes(me.role)) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  return { admin, performedBy: me.id as string };
}

/**
 * POST /api/employees/[id]/link-crm-user  { user_id }
 * Links a staff record to a CRM user. Never changes door access: linking a user
 * who is currently inactive (for example a login not yet approved) does not
 * lock the staff member out. Access follows the user's future changes.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await authorize();
  if ("error" in auth) return auth.error;
  const { admin, performedBy } = auth;

  const parsed = linkSchema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });
  const { user_id } = parsed.data;

  const [{ data: emp }, { data: crmUser }] = await Promise.all([
    admin.from("employees").select("id, full_name, crm_user_id").eq("id", id).single(),
    admin.from("users").select("id, full_name, is_active").eq("id", user_id).single(),
  ]);
  if (!emp) return NextResponse.json({ error: "Employee not found" }, { status: 404 });
  if (!crmUser) return NextResponse.json({ error: "CRM user not found" }, { status: 404 });
  if (emp.crm_user_id === user_id) return NextResponse.json({ ok: true, unchanged: true });
  if (emp.crm_user_id) return NextResponse.json({ error: "Employee is already linked to a CRM user. Unlink first." }, { status: 409 });

  const { error } = await admin.from("employees").update({ crm_user_id: user_id }).eq("id", id);
  if (error) {
    if (error.code === "23505") {
      return NextResponse.json({ error: "That CRM user is already linked to another employee" }, { status: 409 });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  logAudit(admin, {
    entityType: "employee",
    entityId: id,
    action: "update",
    performedBy,
    changes: { crm_user_id: { old: null, new: user_id } },
  });

  return NextResponse.json({ ok: true, crmUserActive: crmUser.is_active });
}

/** DELETE /api/employees/[id]/link-crm-user: unlink. Door access is left as it is. */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await authorize();
  if ("error" in auth) return auth.error;
  const { admin, performedBy } = auth;

  const { data: emp } = await admin.from("employees").select("id, crm_user_id").eq("id", id).single();
  if (!emp) return NextResponse.json({ error: "Employee not found" }, { status: 404 });
  if (!emp.crm_user_id) return NextResponse.json({ ok: true, unchanged: true });

  const { error } = await admin.from("employees").update({ crm_user_id: null }).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  logAudit(admin, {
    entityType: "employee",
    entityId: id,
    action: "update",
    performedBy,
    changes: { crm_user_id: { old: emp.crm_user_id, new: null } },
  });

  return NextResponse.json({ ok: true });
}
