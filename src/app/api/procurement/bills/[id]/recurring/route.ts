import { isAmcOrRepairBill } from "@/lib/procurement/amc-bill-rules";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { RECURRING_BILL_RULE_DEPARTMENTS } from "@/lib/constants";
import { MIN_ACCOUNT_KEY_LENGTH, normaliseAccountNumber } from "@/lib/procurement/billing-accounts";
import { ensureBillingAccount, preapproveAccount } from "@/lib/procurement/billing-accounts-server";

const setupSchema = z.object({
  account_number: z.string().trim().min(MIN_ACCOUNT_KEY_LENGTH).max(60),
  label: z.string().trim().min(1).max(80),
  expected_amount: z.number().positive(),
  tolerance_percent: z.number().min(0).max(100),
  max_auto_approve_amount: z.number().positive(),
  billing_cycle: z.enum(["monthly", "quarterly", "yearly"]),
  department: z.enum(RECURRING_BILL_RULE_DEPARTMENTS),
});

async function requireAdmin() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (dbUser?.role !== "admin") {
    return { error: NextResponse.json({ error: "Only an admin can set up or change a recurring bill" }, { status: 403 }) };
  }
  return { dbUser };
}

/**
 * Makes an already-approved bill the start of a recurring pre-approval, or changes an existing
 * setup (a second call replaces the account's earlier rule). The admin's save is the approval:
 * later bills for the account within the limits go straight to Accounts.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireAdmin();
  if (auth.error) return auth.error;
  const { dbUser } = auth;

  const parsed = setupSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || normaliseAccountNumber(parsed.data.account_number).length < MIN_ACCOUNT_KEY_LENGTH) {
    return NextResponse.json({ error: "Enter the account number printed on the bill, a label and the limits" }, { status: 400 });
  }
  const setup = parsed.data;
  if (setup.max_auto_approve_amount < setup.expected_amount) {
    return NextResponse.json({ error: "The limit cannot be lower than the usual amount" }, { status: 422 });
  }

  const admin = createAdminClient();
  const { data: bill } = await admin
    .from("vendor_bills")
    .select("*, purchase_orders(po_type)")
    .eq("id", id)
    .maybeSingle();
  if (!bill) return NextResponse.json({ error: "Bill not found" }, { status: 404 });
  const po = bill.purchase_orders as { po_type?: string } | null;
  if (isAmcOrRepairBill({ poType: po?.po_type, amcEventId: bill.amc_event_id })) {
    return NextResponse.json({ error: "AMC and repair bills always need approval, so they can't be made recurring" }, { status: 422 });
  }
  if (bill.approval_status !== "approved") {
    return NextResponse.json({ error: "Approve this bill first. You can set up pre-approval while approving it." }, { status: 422 });
  }

  const accountId = await ensureBillingAccount(admin, { vendorId: bill.vendor_id, userId: dbUser!.id, account_number: setup.account_number, label: setup.label });
  if (!accountId) return NextResponse.json({ error: "Could not save the account" }, { status: 500 });

  // Correcting the account: the setup this bill anchored for the old account stops.
  if (bill.billing_account_id && bill.billing_account_id !== accountId) {
    await admin
      .from("procurement_recurring_bill_rules")
      .update({ status: "paused" })
      .eq("anchor_bill_id", id)
      .eq("account_id", bill.billing_account_id)
      .eq("status", "active");
  }
  const { error: tagError } = await admin.from("vendor_bills").update({ billing_account_id: accountId }).eq("id", id);
  if (tagError) return NextResponse.json({ error: "Could not attach the account to the bill" }, { status: 500 });

  const failure = await preapproveAccount(admin, {
    vendorId: bill.vendor_id,
    accountId,
    billId: id,
    userId: dbUser!.id,
    batchType: (bill.payment_batch_type as "immediate" | "15th" | "25th" | null) ?? "immediate",
    expected_amount: setup.expected_amount,
    tolerance_percent: setup.tolerance_percent,
    max_auto_approve_amount: setup.max_auto_approve_amount,
    billing_cycle: setup.billing_cycle,
    department: setup.department,
  });
  if (failure) return NextResponse.json({ error: `Pre-approval was not saved: ${failure}` }, { status: 500 });

  await logAudit(admin, {
    entityType: "vendor_bill",
    entityId: id,
    action: "update",
    performedBy: dbUser!.id,
    changes: { billing_account_id: { old: bill.billing_account_id, new: accountId }, recurring_setup: { old: null, new: "made recurring" } },
  });
  return NextResponse.json({ data: { account_id: accountId } });
}

/** Stops the pre-approval that covers this bill's account. Past and future bills stay as they are. */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireAdmin();
  if (auth.error) return auth.error;
  const { dbUser } = auth;

  const admin = createAdminClient();
  const { data: bill } = await admin.from("vendor_bills").select("id, billing_account_id").eq("id", id).maybeSingle();
  if (!bill) return NextResponse.json({ error: "Bill not found" }, { status: 404 });
  if (!bill.billing_account_id) return NextResponse.json({ error: "This bill has no account" }, { status: 422 });

  const { data: stopped, error } = await admin
    .from("procurement_recurring_bill_rules")
    .update({ status: "paused" })
    .eq("account_id", bill.billing_account_id)
    .eq("status", "active")
    .select("id");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  for (const rule of stopped ?? []) {
    await logAudit(admin, {
      entityType: "recurring_bill_rule",
      entityId: rule.id,
      action: "update",
      performedBy: dbUser!.id,
      changes: { status: { old: "active", new: "paused" } },
    });
  }
  return NextResponse.json({ data: { stopped: stopped?.length ?? 0 } });
}
