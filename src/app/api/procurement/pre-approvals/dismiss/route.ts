import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";

const dismissSchema = z.object({ vendor_id: z.string().uuid(), account_id: z.string().uuid().nullable() });
const restoreSchema = z.object({ id: z.string().uuid() });

async function adminUserId(): Promise<string | NextResponse> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (dbUser?.role !== "admin") return NextResponse.json({ error: "Only an admin can change this list" }, { status: 403 });
  return dbUser.id as string;
}

/** "Not recurring": stop suggesting this vendor and account. Approvals are not affected. */
export async function POST(request: NextRequest) {
  const userId = await adminUserId();
  if (typeof userId !== "string") return userId;
  const parsed = dismissSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose which one to hide" }, { status: 400 });
  const { vendor_id, account_id } = parsed.data;

  const admin = createAdminClient();
  const { error } = await admin
    .from("procurement_recurring_dismissals")
    .insert({ vendor_id, account_id, dismissed_by: userId });
  // 23505: someone already hid it, which is the outcome asked for.
  if (error && error.code !== "23505") return NextResponse.json({ error: "Could not hide it" }, { status: 500 });
  if (!error) {
    await logAudit(admin, {
      entityType: "procurement_vendor",
      entityId: vendor_id,
      action: "update",
      performedBy: userId,
      changes: { recurring_suggestion_hidden: { old: null, new: { account_id } } },
    });
  }
  return NextResponse.json({ data: { hidden: true } });
}

/** "Show again": the vendor and account can be suggested once more. */
export async function DELETE(request: NextRequest) {
  const userId = await adminUserId();
  if (typeof userId !== "string") return userId;
  const parsed = restoreSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose which one to show again" }, { status: 400 });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("procurement_recurring_dismissals")
    .delete()
    .eq("id", parsed.data.id)
    .select("vendor_id, account_id");
  if (error) return NextResponse.json({ error: "Could not show it again" }, { status: 500 });
  const row = data?.[0];
  if (row) {
    await logAudit(admin, {
      entityType: "procurement_vendor",
      entityId: row.vendor_id,
      action: "update",
      performedBy: userId,
      changes: { recurring_suggestion_hidden: { old: { account_id: row.account_id }, new: null } },
    });
  }
  return NextResponse.json({ data: { hidden: false } });
}
