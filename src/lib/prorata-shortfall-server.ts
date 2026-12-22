import type { SupabaseClient } from "@supabase/supabase-js";
import { totalPaid } from "@/lib/settlement";
import { prorataShortfallState, type ProrataShortfallState } from "@/lib/prorata-shortfall";

export interface ProrataShortfall extends ProrataShortfallState {
  statement_id: string;
  statement_number: string | null;
}

/**
 * How much of the proposal's own first invoice (the proposal_pi statement) has
 * been received. Null when there is no live statement, or nothing is short
 * (unpaid statements and fully paid ones are the normal gate's business).
 * Cash plus TDS credited counts, exactly as the statement itself settles.
 */
export async function loadProrataShortfall(admin: SupabaseClient, proposalId: string): Promise<ProrataShortfall | null> {
  const { data: statement } = await admin
    .from("billing_statements")
    .select("id, statement_number, total_amount")
    .eq("proposal_id", proposalId)
    .eq("created_via", "proposal_pi")
    .neq("status", "voided")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!statement) return null;

  const { data: payments } = await admin
    .from("billing_payments")
    .select("amount, tds_amount")
    .eq("billing_statement_id", statement.id);

  const state = prorataShortfallState(Number(statement.total_amount || 0), totalPaid(payments));
  if (state.tier === "complete" || state.paid <= 0) return null;
  return { ...state, statement_id: statement.id as string, statement_number: (statement.statement_number as string | null) ?? null };
}
