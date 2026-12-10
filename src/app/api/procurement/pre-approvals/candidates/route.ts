import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { DEAD_BILL_STATUSES_FILTER } from "@/lib/constants";
import { candidateKey, findRecurringCandidates } from "@/lib/procurement/recurring-candidates";

const LOOKBACK_MONTHS = 9;

// The code can deploy before migration 00813 is applied; until then nothing is hidden.
const MISSING_TABLE = ["PGRST205", "42P01"];

/** Approved bills that look like one recurring charge but have no pre-approval yet. */
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("role").eq("auth_id", user.id).single();
  if (dbUser?.role !== "admin") return NextResponse.json({ error: "Only admin can review recurring bills" }, { status: 403 });

  const since = new Date();
  since.setMonth(since.getMonth() - LOOKBACK_MONTHS);
  const [billsRes, rulesRes, dismissedRes] = await Promise.all([
    supabase
      .from("vendor_bills")
      .select("id, vendor_id, billing_account_id, invoice_date, total_amount")
      .eq("approval_status", "approved")
      .is("electricity_bill_id", null)
      .is("service_report_id", null)
      .gte("invoice_date", since.toISOString().slice(0, 10))
      .not("approval_status", "in", DEAD_BILL_STATUSES_FILTER),
    supabase.from("procurement_recurring_bill_rules").select("vendor_id, account_id").eq("status", "active"),
    supabase
      .from("procurement_recurring_dismissals")
      .select("id, vendor_id, account_id, procurement_vendors(name), vendor_billing_accounts(label)")
      .order("dismissed_at", { ascending: false }),
  ]);
  const dismissedFailed = dismissedRes.error && !MISSING_TABLE.includes(dismissedRes.error.code);
  if (billsRes.error || rulesRes.error || dismissedFailed) return NextResponse.json({ error: "Could not look for recurring bills" }, { status: 500 });

  const rules = rulesRes.data ?? [];
  const dismissedRows = dismissedRes.data ?? [];
  const one = <T,>(value: T | T[] | null) => (Array.isArray(value) ? value[0] ?? null : value);
  const dismissed = dismissedRows.map((d) => ({
    id: d.id,
    vendor_name: one(d.procurement_vendors)?.name ?? "Vendor",
    account_label: one(d.vendor_billing_accounts)?.label ?? null,
  }));
  const found = findRecurringCandidates(billsRes.data ?? [], {
    activeAccountIds: new Set(rules.filter((r) => r.account_id).map((r) => r.account_id as string)),
    vendorsWithUnmappedRule: new Set(rules.filter((r) => !r.account_id).map((r) => r.vendor_id)),
    dismissedKeys: new Set(dismissedRows.map((d) => candidateKey(d.vendor_id, d.account_id))),
  });
  if (found.length === 0) return NextResponse.json({ data: [], dismissed });

  const vendorIds = [...new Set(found.map((c) => c.vendor_id))];
  // Accounts that already have a pre-approval, offered as targets for bills that were never tagged.
  const ruleAccountIds = rules.filter((r) => r.account_id && vendorIds.includes(r.vendor_id)).map((r) => r.account_id as string);
  const accountIds = [...new Set([...(found.map((c) => c.account_id).filter(Boolean) as string[]), ...ruleAccountIds])];
  const [vendors, accounts] = await Promise.all([
    supabase.from("procurement_vendors").select("id, name").in("id", vendorIds),
    accountIds.length ? supabase.from("vendor_billing_accounts").select("id, account_number, label").in("id", accountIds) : Promise.resolve({ data: [] as { id: string; account_number: string; label: string }[] }),
  ]);
  const vendorName = new Map((vendors.data ?? []).map((v) => [v.id, v.name]));
  const accountById = new Map((accounts.data ?? []).map((a) => [a.id, a]));
  return NextResponse.json({
    dismissed,
    data: found.map((c) => ({
      ...c,
      vendor_name: vendorName.get(c.vendor_id) ?? "Vendor",
      account_label: c.account_id ? accountById.get(c.account_id)?.label ?? null : null,
      account_number: c.account_id ? accountById.get(c.account_id)?.account_number ?? null : null,
      vendor_accounts: c.account_id
        ? []
        : rules
            .filter((r) => r.vendor_id === c.vendor_id && r.account_id && accountById.has(r.account_id as string))
            .map((r) => ({ id: r.account_id as string, label: accountById.get(r.account_id as string)!.label, account_number: accountById.get(r.account_id as string)!.account_number })),
    })),
  });
}
