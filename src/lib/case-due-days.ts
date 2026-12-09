import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The payment days agreed in a case's billing profile, or null when the case has
 * none, in which case each send keeps its usual due date.
 */
export async function caseDueDays(db: SupabaseClient, caseId: string | null | undefined): Promise<number | null> {
  if (!caseId) return null;
  const { data, error } = await db
    .from("cases")
    .select("billing_profile:aggregator_billing_profiles!cases_billing_profile_id_fkey(payment_due_days)")
    .eq("id", caseId)
    .maybeSingle();
  // A due date is never worth blocking a send over.
  if (error || !data) return null;
  const profile = data.billing_profile as unknown as { payment_due_days?: number } | null;
  return typeof profile?.payment_due_days === "number" ? profile.payment_due_days : null;
}

/** YYYY-MM-DD, `days` after now. */
export function dueDateAfter(days: number, now: Date = new Date()): string {
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
