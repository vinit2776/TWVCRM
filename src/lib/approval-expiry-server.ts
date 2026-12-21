import type { SupabaseClient } from "@supabase/supabase-js";
import { getCachedSetting } from "@/lib/app-settings-cache";
import { APPROVAL_EXPIRY_SETTING } from "@/lib/approval-expiry";

/** True only when app_settings.approval_expiry_enabled is "true". Absent means off. */
export async function isApprovalExpiryEnabled(admin: SupabaseClient): Promise<boolean> {
  return (await getCachedSetting(admin, APPROVAL_EXPIRY_SETTING).catch(() => null)) === "true";
}
