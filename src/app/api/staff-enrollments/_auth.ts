import { NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { STAFF_ENROLL_ROLES } from "@/lib/staff-enrollment";

/** Signed-in, active head-office user. Returns the service client and the CRM user id. */
export async function authorizeStaffEnrollment() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;

  const admin = createAdminClient();
  const { data: me } = await admin.from("users").select("id, role, is_active").eq("auth_id", user.id).single();
  if (!me || !me.is_active || !(STAFF_ENROLL_ROLES as readonly string[]).includes(me.role)) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) } as const;
  }
  return { admin, userId: me.id as string } as const;
}
