import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { loadBillingAccounts } from "@/lib/procurement/billing-accounts-server";

const ALLOWED_ROLES = ["admin", "manager", "office_admin", "coordinator", "accounts", "viewer"];

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: vendorId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("role").eq("auth_id", user.id).single();
  if (!dbUser || !ALLOWED_ROLES.includes(dbUser.role)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  try {
    return NextResponse.json({ data: await loadBillingAccounts(supabase, vendorId) });
  } catch (err) {
    console.error("[billing-accounts]", err instanceof Error ? err.message : "unknown error");
    return NextResponse.json({ error: "Could not load the vendor's accounts" }, { status: 500 });
  }
}
