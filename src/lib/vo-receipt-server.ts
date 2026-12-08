import type { SupabaseClient } from "@supabase/supabase-js";
import { loadVoReceivableRows, type VoReceivableRow } from "@/lib/vo-receivables-server";
import type { OpenStatement } from "@/lib/vo-receipt-allocation";

export type ReceiptParty = { aggregator_id?: string; case_id?: string };

export type OpenInvoice = OpenStatement & { client_name: string | null; case_number: string | null };

/** The receivable rows a receipt from this party may be split across. */
export function invoicesOfParty(rows: VoReceivableRow[], party: ReceiptParty): OpenInvoice[] {
  return rows
    .filter((r) => (party.aggregator_id ? r.party.key === `agg:${party.aggregator_id}` : r.case_id === party.case_id))
    .map((r) => ({
      id: r.id,
      statement_number: r.statement_number,
      due_date: r.due_date,
      total_amount: r.total_amount,
      paid_to_date: Math.max(0, Math.round(r.total_amount) - r.balance_due),
      client_name: r.client_name,
      case_number: r.case_number,
    }));
}

export async function openInvoicesFor(admin: SupabaseClient, party: ReceiptParty): Promise<OpenInvoice[]> {
  return invoicesOfParty(await loadVoReceivableRows(admin), party);
}

/** What each refusal from the database function means to the person recording. */
export const RECEIPT_REFUSALS: Record<string, string> = {
  STATEMENT_NOT_PAYABLE: "this invoice is voided, written off or still a draft.",
  WRONG_PARTY: "this invoice is not billed to this party.",
  OVERPAYMENT: "more than the balance due. Reload and try again.",
  ALLOCATION_MISMATCH: "The amounts on the invoices don't add up to the amount received.",
  BAD_ALLOCATION: "enter the cash received for this invoice, or remove it.",
  BAD_AMOUNT: "Enter the amount received.",
  DUPLICATE_STATEMENT: "An invoice appears twice.",
  STATEMENT_NOT_FOUND: "An invoice could not be found. Reload and try again.",
  NO_ALLOCATIONS: "Choose at least one invoice.",
  PARTY_REQUIRED: "Choose who paid.",
};
