import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";

/** A 403 to return as-is when the signed-in user's role is not allowed, else null. */
export async function denyUnlessRole(
  supabase: SupabaseClient,
  authId: string,
  roles: readonly string[],
  message: string,
): Promise<NextResponse | null> {
  const { data } = await supabase.from("users").select("role").eq("auth_id", authId).single();
  return data && roles.includes(data.role) ? null : NextResponse.json({ error: message }, { status: 403 });
}
