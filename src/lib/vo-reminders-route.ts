import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const VIEW_ROLES = ["admin", "manager", "accounts", "sales_rep"];
export const SEND_ROLES = ["admin", "manager", "accounts"];

/** Sign-in and role check shared by the VO reminder routes. */
export async function requireRole(roles: string[]): Promise<{ id: string; role: string } | NextResponse> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !roles.includes(dbUser.role)) return NextResponse.json({ error: "Access denied" }, { status: 403 });
  return dbUser as { id: string; role: string };
}
