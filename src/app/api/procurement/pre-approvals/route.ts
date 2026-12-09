import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/** Active pre-approvals that still cover a whole vendor, with the bills each one was used on. */
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("role").eq("auth_id", user.id).single();
  if (dbUser?.role !== "admin") return NextResponse.json({ error: "Only admin can map pre-approvals" }, { status: 403 });

  const { data, error } = await supabase
    .from("procurement_recurring_bill_rules")
    .select("*, procurement_vendors(id, name)")
    .eq("status", "active")
    .order("created_at");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const unmapped = (data ?? []).filter((r) => !r.account_id);
  const rules = await Promise.all(
    unmapped.map(async (rule) => {
      const { data: bills, error: billsError } = await supabase
        .from("vendor_bills")
        .select("id, bill_number, invoice_date, total_amount, auto_approved, payment_status, invoice_file_url")
        .or(`recurring_rule_id.eq.${rule.id},id.eq.${rule.anchor_bill_id}`)
        .order("invoice_date", { ascending: false });
      if (billsError) throw new Error(billsError.message);
      return { ...rule, bills: bills ?? [] };
    }),
  );
  return NextResponse.json({ data: rules });
}
