import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isMissingAccountSchema } from "@/lib/procurement/billing-accounts-server";

/** Every saved vendor account, for choosing one on a material request. */
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("role").eq("auth_id", user.id).single();
  if (!dbUser || !["admin", "manager", "office_admin", "coordinator"].includes(dbUser.role)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  const { data, error } = await supabase
    .from("vendor_billing_accounts")
    .select("id, vendor_id, account_number, label, procurement_vendors(name)")
    .order("label");
  if (error && !isMissingAccountSchema(error.code)) {
    return NextResponse.json({ error: "Could not load accounts" }, { status: 500 });
  }
  return NextResponse.json({ data: data ?? [] });
}
