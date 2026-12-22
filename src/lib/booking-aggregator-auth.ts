import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/** The signed-in user, or the response to send when they may not do this. */
export async function requireRole(roles?: readonly string[]) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
  const { data: dbUser } = await supabase.from("users").select("id, role, full_name").eq("auth_id", user.id).single();
  if (!dbUser || (roles && !roles.includes(dbUser.role))) {
    return { response: NextResponse.json({ error: "Insufficient permissions" }, { status: 403 }) } as const;
  }
  return { supabase, user: dbUser as { id: string; role: string; full_name: string } } as const;
}
