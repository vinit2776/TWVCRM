import { NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { loadWaitingForMe } from "@/lib/waiting-for-me";
import { isApprovalExpiryEnabled } from "@/lib/approval-expiry-server";

/**
 * GET /api/approvals/waiting
 *
 * Everything waiting on the signed-in admin or manager, limited to what they
 * can act on. A sales rep gets only the VO addenda they may approve. Anyone
 * else gets an empty list.
 */
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase
    .from("users")
    .select("id, role")
    .eq("auth_id", user.id)
    .single();
  if (!dbUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();
  const [data, expiryEnabled] = await Promise.all([loadWaitingForMe(admin, dbUser), isApprovalExpiryEnabled(admin)]);
  return NextResponse.json({ data: { ...data, expiry_enabled: expiryEnabled } });
}
