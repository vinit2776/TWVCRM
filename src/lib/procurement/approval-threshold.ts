import type { SupabaseClient } from "@supabase/supabase-js";
import { PROCUREMENT_APPROVAL_THRESHOLDS } from "@/lib/constants";

/** Material requests above this amount need an admin. */
export async function getApprovalThreshold(supabase: SupabaseClient): Promise<number> {
  const { data } = await supabase
    .from("app_settings")
    .select("value")
    .eq("key", "procurement_approval_threshold")
    .maybeSingle();
  if (data?.value) {
    const parsed = parseInt(data.value, 10);
    if (!isNaN(parsed)) return parsed;
  }
  return PROCUREMENT_APPROVAL_THRESHOLDS.ADMIN_REQUIRED_ABOVE;
}
