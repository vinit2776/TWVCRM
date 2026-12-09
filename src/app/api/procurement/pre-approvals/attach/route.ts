import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { splitAttachable } from "@/lib/procurement/attach-bills";

const bodySchema = z.object({
  account_id: z.string().uuid(),
  bill_ids: z.array(z.string().uuid()).min(1).max(50),
});

/** Tags past bills with an account that already has a pre-approval. The pre-approval itself is not touched. */
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (dbUser?.role !== "admin") return NextResponse.json({ error: "Only an admin can attach bills to an account" }, { status: 403 });

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose an account and at least one bill" }, { status: 400 });
  const { account_id, bill_ids } = parsed.data;

  const admin = createAdminClient();
  const { data: account } = await admin.from("vendor_billing_accounts").select("id, vendor_id").eq("id", account_id).maybeSingle();
  if (!account) return NextResponse.json({ error: "That account no longer exists" }, { status: 404 });

  const { data: bills, error } = await admin
    .from("vendor_bills")
    .select("id, vendor_id, billing_account_id, approval_status")
    .in("id", bill_ids);
  if (error) return NextResponse.json({ error: "Could not load the bills" }, { status: 500 });

  const split = splitAttachable(bills ?? [], account);
  if (split.ok.length === 0) {
    return NextResponse.json({ error: "None of these bills can be attached to that account", skipped: split.skipped }, { status: 422 });
  }

  const { error: updateError } = await admin
    .from("vendor_bills")
    .update({ billing_account_id: account.id })
    .in("id", split.ok)
    .is("billing_account_id", null);
  if (updateError) return NextResponse.json({ error: "Could not attach the bills" }, { status: 500 });

  for (const id of split.ok) {
    await logAudit(admin, {
      entityType: "vendor_bill",
      entityId: id,
      action: "update",
      performedBy: dbUser.id,
      changes: { billing_account_id: { old: null, new: account.id } },
    });
  }
  return NextResponse.json({ data: { attached: split.ok.length, skipped: split.skipped } });
}
