import type { SupabaseClient } from "@supabase/supabase-js";

/** Code can reach an environment before the migration does; there is nothing to count there. */
const MISSING = ["PGRST205", "PGRST204", "42P01", "42703"];

/** Deposit that moved because of exit releases: transfers in and out, reserved, and refunds no contract row holds. */
export async function loadTransferTotals(admin: SupabaseClient, leadId: string) {
  const totals = { in: 0, out: 0, reserved: 0, releasedOut: 0 };
  const [transfers, settlements] = await Promise.all([
    admin
      .from("deposit_transfers")
      .select("from_lead_id, to_lead_id, amount, status")
      .or(`from_lead_id.eq.${leadId},to_lead_id.eq.${leadId}`)
      .neq("status", "rejected"),
    admin
      .from("exit_settlements")
      .select("pool_only_amount")
      .eq("lead_id", leadId)
      .in("status", ["approved", "paid", "closed"]),
  ]);
  for (const { error } of [transfers, settlements]) {
    if (error && !MISSING.includes(error.code)) throw new Error(error.message);
  }

  for (const t of transfers.data ?? []) {
    const amount = Number(t.amount);
    const incoming = t.to_lead_id === leadId;
    if (t.status === "approved") totals[incoming ? "in" : "out"] += amount;
    else if (!incoming) totals.reserved += amount;
  }
  for (const s of settlements.data ?? []) totals.releasedOut += Number(s.pool_only_amount ?? 0);
  return totals;
}
