import type { SupabaseClient } from "@supabase/supabase-js";
import { balanceDue, totalPaid } from "@/lib/settlement";
import { VO_STATEMENT_OR, adhocFollowupOff, isFoldedAdhoc } from "@/lib/vo-adhoc-statements";
import { billedPartyForStatement, type BilledParty, type BilledPartyCase } from "@/lib/vo-billed-party";

const PAGE = 1000;

export interface VoReceivableRow {
  id: string;
  statement_number: string | null;
  statement_type: string;
  due_date: string | null;
  total_amount: number;
  balance_due: number;
  payment_status: string | null;
  held_at: string | null;
  proforma_sent_at: string | null;
  emailed_at: string | null;
  tally_delivered_at: string | null;
  created_at: string;
  /** A case ad-hoc invoice already chased today: exempt from backlog sign-off. */
  folded_adhoc: boolean;
  case_id: string | null;
  case_number: string | null;
  client_name: string | null;
  party: BilledParty;
}

/**
 * Every unpaid or part-paid Virtual Office invoice with its billed party and
 * balance, read in pages so the 1,000-row API cap never silently truncates.
 * Voided, cancellation-requested, draft, written-off and fully paid rows are left out.
 */
export async function loadVoReceivableRows(supabase: SupabaseClient): Promise<VoReceivableRow[]> {
  const out: VoReceivableRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("billing_statements")
      .select(
        `id, statement_number, statement_type, due_date, total_amount, payment_status, status,
         held_at, proforma_sent_at, emailed_at, tally_delivered_at, created_at, buyer_gstin,
         created_via, case_id, aggregator_id,
         invoice:proforma_invoices!billing_statements_invoice_id_fkey(followup_enabled),
         aggregator:aggregators!billing_statements_aggregator_id_fkey(id, name, primary_email, primary_phone, gst_number),
         case:cases!billing_statements_case_id_fkey(
           id, case_number, client_name, client_company_name, client_email, client_phone, client_gst_number,
           aggregator_id, bill_to,
           aggregator:aggregators!cases_aggregator_id_fkey(id, name, billing_method, primary_email, primary_phone, gst_number)
         ),
         payments:billing_payments(amount, tds_amount)`
      )
      .or(VO_STATEMENT_OR)
      .in("status", ["finalized", "exported"])
      .in("payment_status", ["unpaid", "partially_paid"])
      .is("voided_at", null)
      .is("cancellation_requested_at", null)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not load VO receivables: ${error.message}`);
    const rows = data ?? [];
    for (const r of rows as unknown as Array<Record<string, unknown>>) {
      const c = (r.case ?? null) as (BilledPartyCase & { case_number?: string | null }) | null;
      const aggregator = (r.aggregator ?? null) as Parameters<typeof billedPartyForStatement>[2];
      const total = Number(r.total_amount ?? 0);
      const balance = balanceDue(total, totalPaid(r.payments as { amount: number; tds_amount: number }[]));
      if (balance <= 0) continue;
      const probe = { statement_type: r.statement_type as string, created_via: (r.created_via as string | null) ?? null, case_id: (r.case_id as string | null) ?? null };
      if (adhocFollowupOff(probe, (r.invoice ?? null) as { followup_enabled?: boolean | null } | null)) continue;
      out.push({
        id: r.id as string,
        statement_number: (r.statement_number as string | null) ?? null,
        statement_type: r.statement_type as string,
        due_date: (r.due_date as string | null) ?? null,
        total_amount: total,
        balance_due: balance,
        payment_status: (r.payment_status as string | null) ?? null,
        held_at: (r.held_at as string | null) ?? null,
        proforma_sent_at: (r.proforma_sent_at as string | null) ?? null,
        emailed_at: (r.emailed_at as string | null) ?? null,
        tally_delivered_at: (r.tally_delivered_at as string | null) ?? null,
        created_at: r.created_at as string,
        folded_adhoc: isFoldedAdhoc(probe),
        case_id: (r.case_id as string | null) ?? null,
        case_number: c?.case_number ?? null,
        client_name: c ? c.client_company_name || c.client_name : null,
        party: billedPartyForStatement(
          { statement_type: r.statement_type as string, aggregator_id: (r.aggregator_id as string | null) ?? null, case_id: (r.case_id as string | null) ?? null, buyer_gstin: (r.buyer_gstin as string | null) ?? null },
          c,
          aggregator
        ),
      });
    }
    if (rows.length < PAGE) break;
  }
  return out;
}
