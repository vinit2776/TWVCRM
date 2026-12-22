import { NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { loadRequestsBy } from "@/lib/my-requests";
import { isApprovalExpiryEnabled } from "@/lib/approval-expiry-server";

/**
 * GET /api/approvals/mine
 *
 * What the signed-in person asked for that is still waiting for someone else,
 * with the 14-day countdown and any pin. Open to every signed-in user: the
 * list is always filtered to their own requests.
 */
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();
  const [data, expiryEnabled] = await Promise.all([loadRequestsBy(admin, dbUser.id), isApprovalExpiryEnabled(admin)]);
  return NextResponse.json({ data: { ...data, expiry_enabled: expiryEnabled } });
}
