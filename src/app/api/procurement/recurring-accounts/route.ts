import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { DEAD_BILL_STATUSES_FILTER } from "@/lib/constants";
import { dueState, sortRecurringRows, type RecurringAccountRow } from "@/lib/procurement/recurring-due";

const ROLES = ["admin", "manager", "office_admin"];

/** Pre-approved accounts with their latest bill, so a user can record a repeat bill without a new request. */
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("role").eq("auth_id", user.id).single();
  if (!dbUser || !ROLES.includes(dbUser.role)) return NextResponse.json({ error: "Access denied" }, { status: 403 });

  const { data: rules, error } = await supabase
    .from("procurement_recurring_bill_rules")
    .select("id, vendor_id, account_id, billing_cycle, expected_amount, tolerance_percent, max_auto_approve_amount, anchor_bill_id")
    .eq("status", "active")
    .not("account_id", "is", null);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!rules?.length) return NextResponse.json({ data: [] });

  const accountIds = rules.map((r) => r.account_id as string);
  const vendorIds = [...new Set(rules.map((r) => r.vendor_id as string))];
  const [accountsRes, vendorsRes, billsRes] = await Promise.all([
    supabase.from("vendor_billing_accounts").select("id, account_number, label").in("id", accountIds),
    supabase.from("procurement_vendors").select("id, name").in("id", vendorIds),
    supabase
      .from("vendor_bills")
      .select("billing_account_id, invoice_date, total_amount")
      .in("billing_account_id", accountIds)
      .not("approval_status", "in", DEAD_BILL_STATUSES_FILTER)
      .order("invoice_date", { ascending: false }),
  ]);
  if (accountsRes.error || vendorsRes.error || billsRes.error) {
    return NextResponse.json({ error: "Could not load recurring accounts" }, { status: 500 });
  }

  const accounts = new Map((accountsRes.data ?? []).map((a) => [a.id, a]));
  const vendors = new Map((vendorsRes.data ?? []).map((v) => [v.id, v.name]));
  const latest = new Map<string, { invoice_date: string; total_amount: number }>();
  for (const b of billsRes.data ?? []) {
    if (b.billing_account_id && !latest.has(b.billing_account_id)) latest.set(b.billing_account_id, b);
  }

  const rows: RecurringAccountRow[] = rules.flatMap((r) => {
    const account = accounts.get(r.account_id as string);
    if (!account) return [];
    const last = latest.get(account.id) ?? null;
    return [{
      rule_id: r.id,
      vendor_id: r.vendor_id,
      vendor_name: vendors.get(r.vendor_id) ?? "Vendor",
      account_id: account.id,
      account_label: account.label,
      account_number: account.account_number,
      billing_cycle: r.billing_cycle,
      last_invoice_date: last?.invoice_date ?? null,
      last_amount: last ? Number(last.total_amount) : null,
      state: dueState({ lastInvoiceDate: last?.invoice_date ?? null, billingCycle: r.billing_cycle }),
      expected_amount: Number(r.expected_amount),
      tolerance_percent: Number(r.tolerance_percent),
      max_auto_approve_amount: Number(r.max_auto_approve_amount),
      anchor_bill_id: r.anchor_bill_id ?? null,
    }];
  });
  return NextResponse.json({ data: sortRecurringRows(rows) });
}
