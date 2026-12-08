import type { SupabaseClient } from "@supabase/supabase-js";
import { totalPaid } from "@/lib/settlement";

/** The proposal's first-month proforma statement, if one is live (sent, not voided or draft). */
export async function loadFirstPaymentStatement(client: SupabaseClient, proposalId: string) {
  const { data } = await client
    .from("billing_statements")
    .select("id, total_amount, payment_status")
    .eq("proposal_id", proposalId)
    .eq("created_via", "proposal_pi")
    .not("status", "in", "(voided,draft)")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data as { id: string; total_amount: number; payment_status: string } | null;
}

/** What the first payment is for and how much of it has arrived. */
export async function loadFirstPaymentPosition(client: SupabaseClient, proposalId: string, proposalTotal: number) {
  const statement = await loadFirstPaymentStatement(client, proposalId);
  const { data: rows } = statement
    ? await client.from("billing_payments").select("amount, tds_amount").eq("billing_statement_id", statement.id)
    : await client.from("proposal_first_payment_receipts").select("amount").eq("proposal_id", proposalId);
  const expected = statement ? Math.round(Number(statement.total_amount)) : proposalTotal;
  const received = statement ? totalPaid(rows) : (rows ?? []).reduce((s, r) => s + Number(r.amount), 0);
  return { expected, received, balance: Math.max(0, Math.round((expected - received) * 100) / 100) };
}
