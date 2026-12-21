import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { evictCachedSetting } from "@/lib/app-settings-cache";
import { APPROVAL_EXPIRY_SETTING } from "@/lib/approval-expiry";
import { isApprovalExpiryEnabled } from "@/lib/approval-expiry-server";
import { runApprovalExpiry } from "@/lib/approval-expiry-run";
import { summarizeRun } from "@/lib/approval-expiry-run-plan";

export const maxDuration = 300;

const bodySchema = z.object({ action: z.enum(["enable", "disable", "run_now"]) });

/**
 * POST /api/admin/approval-expiry — admin only.
 *   enable / disable: switches the 14-day expiry (app_settings.approval_expiry_enabled).
 *   run_now: runs the expiry at once (only while it is switched on) and returns what it did.
 */
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: me } = await supabase.from("users").select("id, role").eq("auth_id", user.id).maybeSingle();
  if (me?.role !== "admin") return NextResponse.json({ error: "Only an admin can change approval expiry" }, { status: 403 });

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "action must be enable, disable or run_now" }, { status: 400 });
  const { action } = parsed.data;
  const admin = createAdminClient();

  if (action === "run_now") {
    if (!(await isApprovalExpiryEnabled(admin, { fresh: true }))) {
      return NextResponse.json({ error: "Switch expiry on before running it." }, { status: 409 });
    }
    const result = await runApprovalExpiry(admin, { dryRun: false });
    void logAudit(admin, {
      entityType: "app_setting",
      entityId: APPROVAL_EXPIRY_SETTING,
      action: "update",
      performedBy: me.id,
      changes: { run_now: { old: null, new: summarizeRun(result) } },
    });
    return NextResponse.json({ summary: summarizeRun(result), ...result });
  }

  const value = action === "enable" ? "true" : "false";
  const { data: cur } = await admin.from("app_settings").select("value").eq("key", APPROVAL_EXPIRY_SETTING).maybeSingle();
  const { error } = await admin
    .from("app_settings")
    .upsert({ key: APPROVAL_EXPIRY_SETTING, value, updated_by: me.id }, { onConflict: "key" });
  if (error) return NextResponse.json({ error: "Could not save the setting" }, { status: 500 });
  evictCachedSetting(APPROVAL_EXPIRY_SETTING);
  void logAudit(admin, {
    entityType: "app_setting",
    entityId: APPROVAL_EXPIRY_SETTING,
    action: "update",
    performedBy: me.id,
    changes: { [APPROVAL_EXPIRY_SETTING]: { old: cur?.value ?? null, new: value } },
  });
  return NextResponse.json({ enabled: value === "true" });
}
