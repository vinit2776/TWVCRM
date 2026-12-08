import type { SupabaseClient } from "@supabase/supabase-js";

/** Approved money in and out, and what is reserved by a pending outgoing request. */
export async function loadTransferTotals(admin: SupabaseClient, leadId: string) {
  const { data, error } = await admin
    .from("deposit_transfers")
    .select("from_lead_id, to_lead_id, amount, status")
    .or(`from_lead_id.eq.${leadId},to_lead_id.eq.${leadId}`)
    .neq("status", "rejected");
  // Code can reach an environment before the migration does; there are no transfers there.
  if (error) {
    if (error.code === "PGRST205" || error.code === "42P01") return { in: 0, out: 0, reserved: 0 };
    throw new Error(error.message);
  }

  const totals = { in: 0, out: 0, reserved: 0 };
  for (const t of data ?? []) {
    const amount = Number(t.amount);
    const incoming = t.to_lead_id === leadId;
    if (t.status === "approved") totals[incoming ? "in" : "out"] += amount;
    else if (!incoming) totals.reserved += amount;
  }
  return totals;
}
