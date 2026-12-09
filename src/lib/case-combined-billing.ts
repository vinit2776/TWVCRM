import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Cases already billed through the older combined partner invoice. Such a case
 * must not also get an invoice of its own.
 */
export async function casesOnCombinedInvoices(
  db: SupabaseClient,
  aggregatorId: string,
): Promise<Set<string>> {
  const covered = new Set<string>();

  const { data: links, error } = await db
    .from("billing_statement_cases")
    .select("case_id, billing_statement:billing_statements!billing_statement_cases_billing_statement_id_fkey!inner(aggregator_id, statement_type, voided_at)")
    .eq("billing_statement.aggregator_id", aggregatorId)
    .eq("billing_statement.statement_type", "vo_aggregator_consolidated")
    .is("billing_statement.voided_at", null);
  // Treating an unreadable answer as "not billed" would bill the case twice.
  if (error) throw new Error(`Could not check combined invoices: ${error.message}`);
  for (const l of links ?? []) covered.add(l.case_id as string);

  // Older combined invoices that never got a billing statement keep the cases only in their items.
  const { data: invoices, error: invoiceError } = await db
    .from("aggregator_invoices")
    .select("items, status")
    .eq("aggregator_id", aggregatorId)
    .is("billing_statement_id", null)
    .neq("status", "cancelled");
  if (invoiceError) throw new Error(`Could not check combined invoices: ${invoiceError.message}`);
  for (const inv of invoices ?? []) {
    for (const item of (inv.items ?? []) as { case_id?: string }[]) {
      if (item.case_id) covered.add(item.case_id);
    }
  }
  return covered;
}

export const ON_COMBINED_INVOICE =
  "This case is already billed on a combined partner invoice, so it can't have an invoice of its own.";
