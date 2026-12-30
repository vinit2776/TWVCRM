/**
 * Server side of the call log. Which customer a statement belongs to is decided
 * here, the same way the receivables page groups its rows.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { FOLLOW_UP_MARKER } from "@/lib/follow-up-email";
import { CALL_OUTCOMES, type CollectionCall, type CustomerCallState } from "@/lib/collection-calls";

export const CUSTOMER_COLUMNS = ["lead_id", "case_id", "aggregator_id", "booking_aggregator_id", "booking_id"] as const;
export type CustomerColumn = (typeof CUSTOMER_COLUMNS)[number];
export interface CustomerRef {
  column: CustomerColumn;
  id: string;
}

type Owner = { lead?: { id: string } | null } | null | undefined;
export interface StatementOwners {
  id: string;
  booking_aggregator_id?: string | null;
  aggregator_id?: string | null;
  contract?: Owner;
  proposal?: Owner;
  invoice?: Owner;
  booking?: ({ id: string; lead?: { id: string } | null }) | null;
  case?: { id: string; bill_to?: string | null; aggregator_id?: string | null } | null;
}

export const STATEMENT_OWNER_SELECT = `
  id, booking_aggregator_id, aggregator_id,
  contract:contracts!billing_statements_contract_id_fkey(lead:leads!contracts_lead_id_fkey(id)),
  proposal:proposals!billing_statements_proposal_id_fkey(lead:leads!proposals_lead_id_fkey(id)),
  invoice:proforma_invoices!billing_statements_invoice_id_fkey(lead:leads!proforma_invoices_lead_id_fkey(id)),
  booking:bookings!billing_statements_booking_id_fkey(id, lead:leads!bookings_lead_id_fkey(id)),
  case:cases!billing_statements_case_id_fkey(id, bill_to, aggregator_id)
`;

export function customerRefOf(s: StatementOwners): CustomerRef | null {
  if (s.case?.bill_to === "aggregator" && s.case.aggregator_id) return { column: "aggregator_id", id: s.case.aggregator_id };
  const lead = s.contract?.lead ?? s.proposal?.lead ?? s.invoice?.lead ?? s.booking?.lead;
  if (lead?.id) return { column: "lead_id", id: lead.id };
  if (s.booking_aggregator_id) return { column: "booking_aggregator_id", id: s.booking_aggregator_id };
  if (s.aggregator_id) return { column: "aggregator_id", id: s.aggregator_id };
  if (s.case?.id) return { column: "case_id", id: s.case.id };
  if (s.booking?.id) return { column: "booking_id", id: s.booking.id };
  return null;
}

/** True while migration 00842 has not been applied to this database. */
export function isCallLogMissing(error: { code?: string } | null | undefined): boolean {
  return !!error?.code && ["PGRST205", "PGRST204", "42P01"].includes(error.code);
}

export const CALL_SELECT =
  "id, lead_id, case_id, aggregator_id, booking_aggregator_id, booking_id, contact_name, contact_phone, outcome, notes, promised_date, promised_amount, next_call_date, created_at, author:users!collection_calls_created_by_fkey(full_name)";

type CallRow = Omit<CollectionCall, "by"> &
  Partial<Record<CustomerColumn, string | null>> & { author?: { full_name: string } | null };

export function toCall(row: CallRow): CollectionCall {
  return {
    id: row.id,
    contact_name: row.contact_name,
    contact_phone: row.contact_phone,
    outcome: row.outcome,
    notes: row.notes,
    promised_date: row.promised_date,
    promised_amount: row.promised_amount === null ? null : Number(row.promised_amount),
    next_call_date: row.next_call_date,
    created_at: row.created_at,
    by: row.author?.full_name ?? null,
  };
}

const BATCH = 100;
const chunks = <T,>(list: T[]) =>
  Array.from({ length: Math.ceil(list.length / BATCH) }, (_, i) => list.slice(i * BATCH, (i + 1) * BATCH));

/**
 * The latest call and the latest attempt (call or follow-up email) for each
 * customer on the page. `available` is false until the table exists.
 */
export async function loadCallStates(
  admin: SupabaseClient,
  customers: Array<{ statementId: string; ref: CustomerRef }>,
): Promise<{ available: boolean; states: Record<string, CustomerCallState> }> {
  const states: Record<string, CustomerCallState> = {};
  const of = (key: string) => (states[key] ??= { call: null, last: null });

  for (const column of CUSTOMER_COLUMNS) {
    const ids = [...new Set(customers.filter((c) => c.ref.column === column).map((c) => c.ref.id))];
    for (const batch of chunks(ids)) {
      const { data, error } = await admin
        .from("collection_calls").select(CALL_SELECT).in(column, batch).order("created_at", { ascending: false });
      if (error) {
        if (!isCallLogMissing(error)) console.error("[collection-calls] load failed:", error.message);
        return { available: false, states: {} };
      }
      for (const row of (data ?? []) as unknown as CallRow[]) {
        const state = of(row[column]!);
        if (!state.call) {
          state.call = toCall(row);
          state.last = { at: row.created_at, by: state.call.by, label: CALL_OUTCOMES[state.call.outcome] };
        }
      }
    }
  }

  const keyOfStatement = new Map(customers.map((c) => [c.statementId, c.ref.id]));
  for (const batch of chunks([...keyOfStatement.keys()])) {
    const { data, error } = await admin
      .from("communications_log")
      .select("entity_id, created_at, sender:users!communications_log_sent_by_fkey(full_name)")
      .eq("entity_type", "billing_statement")
      .eq("status", "sent")
      .like("body", `${FOLLOW_UP_MARKER}%`)
      .in("entity_id", batch);
    if (error) {
      console.error("[collection-calls] follow-ups not loaded:", error.message);
      break;
    }
    for (const row of (data ?? []) as unknown as Array<{ entity_id: string; created_at: string; sender: { full_name: string } | null }>) {
      const state = of(keyOfStatement.get(row.entity_id)!);
      if (!state.last || Date.parse(row.created_at) > Date.parse(state.last.at)) {
        state.last = { at: row.created_at, by: row.sender?.full_name ?? null, label: "Follow-up email" };
      }
    }
  }
  return { available: true, states };
}
