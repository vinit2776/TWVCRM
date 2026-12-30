import type { SupabaseClient } from "@supabase/supabase-js";
import { INBOX_ROLES } from "@/lib/tally-handoff";

/** Who works with contracts or books deposits. */
const RECEIPT_ROLES: readonly string[] = [...INBOX_ROLES, "sales_rep"];

export async function canViewDepositReceipts(supabase: SupabaseClient, authId: string): Promise<boolean> {
  const { data } = await supabase.from("users").select("role").eq("auth_id", authId).single();
  return !!data && RECEIPT_ROLES.includes(data.role);
}
