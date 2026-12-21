import type { SupabaseClient } from "@supabase/supabase-js";
import { evictCachedSetting, getCachedSetting } from "@/lib/app-settings-cache";
import { APPROVAL_EXPIRY_SETTING } from "@/lib/approval-expiry";

/**
 * True only when app_settings.approval_expiry_enabled is "true". Absent means off.
 * fresh skips the 5-minute settings cache: the run itself must never act on a
 * switch that was turned off on another instance a moment ago.
 */
export async function isApprovalExpiryEnabled(admin: SupabaseClient, opts: { fresh?: boolean } = {}): Promise<boolean> {
  if (opts.fresh) evictCachedSetting(APPROVAL_EXPIRY_SETTING);
  return (await getCachedSetting(admin, APPROVAL_EXPIRY_SETTING).catch(() => null)) === "true";
}
