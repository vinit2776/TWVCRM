import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { MIN_ACCOUNT_KEY_LENGTH, normaliseAccountNumber } from "@/lib/procurement/billing-accounts";
import { ensureBillingAccount } from "@/lib/procurement/billing-accounts-server";

const mapSchema = z.object({
  account_number: z.string().trim().min(MIN_ACCOUNT_KEY_LENGTH).max(60),
  label: z.string().trim().min(1).max(80),
});

/** Ties a vendor-wide pre-approval to one account number, and tags the bills it was used on. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ ruleId: string }> }) {
  const { ruleId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (dbUser?.role !== "admin") return NextResponse.json({ error: "Only admin can map pre-approvals" }, { status: 403 });

  const parsed = mapSchema.safeParse(await request.json());
  if (!parsed.success || normaliseAccountNumber(parsed.data.account_number).length < MIN_ACCOUNT_KEY_LENGTH) {
    return NextResponse.json({ error: "Enter the account number printed on the bill and a label" }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: rule } = await admin.from("procurement_recurring_bill_rules").select("*").eq("id", ruleId).maybeSingle();
  if (!rule || rule.status !== "active" || rule.account_id) {
    return NextResponse.json({ error: "This pre-approval is already mapped or no longer active" }, { status: 409 });
  }

  const accountId = await ensureBillingAccount(admin, { vendorId: rule.vendor_id, userId: dbUser.id, ...parsed.data });
  if (!accountId) return NextResponse.json({ error: "Could not save the account" }, { status: 500 });

  const { error: updateError } = await admin
    .from("procurement_recurring_bill_rules")
    .update({ account_id: accountId })
    .eq("id", ruleId)
    .is("account_id", null);
  if (updateError) {
    const taken = updateError.code === "23505";
    return NextResponse.json(
      { error: taken ? "That account already has an active pre-approval" : updateError.message },
      { status: taken ? 409 : 500 },
    );
  }

  const { error: tagError } = await admin
    .from("vendor_bills")
    .update({ billing_account_id: accountId })
    .or(`recurring_rule_id.eq.${ruleId},id.eq.${rule.anchor_bill_id}`)
    .is("billing_account_id", null);
  if (tagError) console.error("[pre-approvals] tagging past bills failed:", tagError.code);

  await logAudit(admin, {
    entityType: "recurring_bill_rule",
    entityId: ruleId,
    action: "update",
    performedBy: dbUser.id,
    changes: { account_id: { old: null, new: accountId } },
  });

  return NextResponse.json({ data: { account_id: accountId } });
}
