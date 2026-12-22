import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * True when the error means the database function does not exist yet
 * (migration not applied): PostgREST reports PGRST202, Postgres 42883.
 */
export function isMissingFunctionError(error: { code?: string | null } | null | undefined): boolean {
  return error?.code === "PGRST202" || error?.code === "42883";
}

/**
 * The contract a deposit adjustment on this statement is filed under. The
 * deposit pool is per customer, so an invoice with no contract of its own (an
 * ad-hoc invoice) uses the contract its invoice is attributed to, else the
 * customer's most recent contract (resolve_statement_deposit_contract, 00820).
 *
 * Before 00820 is applied, falls back to the statement's own contract, which
 * is how it worked before. Returns null when there is no contract to use.
 */
export async function resolveDepositContractForStatement(
  admin: SupabaseClient,
  statement: { id: string; contract_id: string | null },
): Promise<string | null> {
  const { data, error } = await admin.rpc("resolve_statement_deposit_contract", {
    p_statement_id: statement.id,
  });
  if (error) {
    if (!isMissingFunctionError(error)) {
      console.error("[deposit] contract lookup failed:", error.message);
    }
    return statement.contract_id;
  }
  return (data as string | null) ?? null;
}
