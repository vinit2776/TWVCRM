import type { SupabaseClient } from "@supabase/supabase-js";
import { deriveVoInvoice, type VoInvoiceState } from "@/lib/vo-invoice-status";
import { billedPartyForStatement, type BilledParty, type BilledPartyCase } from "@/lib/vo-billed-party";

const VO_TYPES = ["vo_case", "vo_renewal", "vo_aggregator_consolidated"];
const PAGE = 1000;

export interface VoInvoicePayment {
  amount: number;
  tds_amount: number;
  tds_section: string | null;
  payment_date: string;
  payment_mode: string | null;
  payment_reference: string | null;
  recorded_by_name: string | null;
}

export interface VoInvoiceRow {
  id: string;
  statement_number: string | null;
  gst_invoice_number: string | null;
  statement_type: string;
  invoice_type: string | null;
  due_date: string | null;
  /** YYYY-MM-DD the invoice was raised (created). */
  invoice_date: string;
  total_amount: number;
  /** Accounts put this invoice on hold: it is not chased. */
  on_hold: boolean;
  case_id: string | null;
  case_number: string | null;
  client_name: string | null;
  party: BilledParty;
  state: VoInvoiceState;
  payments: VoInvoicePayment[];
}

/**
 * Every Virtual Office invoice, any status, with payments and billed party.
 * Read in pages so the 1,000-row API cap cannot truncate; status, filters,
 * totals and paging are applied by the caller on the derived rows.
 */
export async function loadVoInvoices(supabase: SupabaseClient, today: string): Promise<VoInvoiceRow[]> {
  const out: VoInvoiceRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("billing_statements")
      .select(
        `id, statement_number, gst_invoice_number, statement_type, invoice_type, due_date, total_amount, created_at,
         voided_at, cancellation_requested_at, pi_cancelled_at, written_off_at, written_off_amount, held_at,
         proforma_sent_at, emailed_at, tally_delivered_at, buyer_gstin, case_id, aggregator_id,
         aggregator:aggregators!billing_statements_aggregator_id_fkey(id, name, primary_email, primary_phone, gst_number),
         case:cases!billing_statements_case_id_fkey(
           id, case_number, client_name, client_company_name, client_email, client_phone, client_gst_number,
           aggregator_id, bill_to,
           aggregator:aggregators!cases_aggregator_id_fkey(id, name, billing_method, primary_email, primary_phone, gst_number)
         ),
         payments:billing_payments(amount, tds_amount, tds_section, payment_date, payment_mode, payment_reference,
           recorder:users!billing_payments_recorded_by_fkey(full_name))`
      )
      // A case's ad-hoc invoice is a "usage" statement; reminders and the statement of account count it too.
      .or(`statement_type.in.(${VO_TYPES.join(",")}),and(created_via.eq.adhoc_invoice,case_id.not.is.null)`)
      .neq("status", "draft")
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not load VO invoices: ${error.message}`);
    const rows = (data ?? []) as unknown as Array<Record<string, unknown>>;
    for (const r of rows) {
      const c = (r.case ?? null) as (BilledPartyCase & { case_number?: string | null }) | null;
      const rawPayments = ((r.payments ?? []) as Array<Record<string, unknown>>).map((p) => ({
        amount: Number(p.amount ?? 0),
        tds_amount: Number(p.tds_amount ?? 0),
        tds_section: (p.tds_section as string | null) ?? null,
        payment_date: String(p.payment_date ?? ""),
        payment_mode: (p.payment_mode as string | null) ?? null,
        payment_reference: (p.payment_reference as string | null) ?? null,
        recorded_by_name: ((p.recorder as { full_name?: string | null } | null)?.full_name) ?? null,
      }));
      const delivered = !!(r.proforma_sent_at || r.emailed_at || r.tally_delivered_at);
      const state = deriveVoInvoice(
        {
          total_amount: r.total_amount as number | string | null,
          voided_at: (r.voided_at as string | null) ?? null,
          cancellation_requested_at: (r.cancellation_requested_at as string | null) ?? null,
          pi_cancelled_at: (r.pi_cancelled_at as string | null) ?? null,
          written_off_at: (r.written_off_at as string | null) ?? null,
          written_off_amount: (r.written_off_amount as number | string | null) ?? null,
          due_date: (r.due_date as string | null) ?? null,
          delivered,
          payments: rawPayments,
        },
        today
      );
      out.push({
        id: r.id as string,
        statement_number: (r.statement_number as string | null) ?? null,
        gst_invoice_number: (r.gst_invoice_number as string | null) ?? null,
        statement_type: r.statement_type as string,
        invoice_type: (r.invoice_type as string | null) ?? null,
        due_date: (r.due_date as string | null) ?? null,
        invoice_date: String(r.created_at).slice(0, 10),
        total_amount: Number(r.total_amount ?? 0),
        on_hold: !!r.held_at,
        case_id: (r.case_id as string | null) ?? null,
        case_number: c?.case_number ?? null,
        client_name: c ? c.client_company_name || c.client_name : null,
        party: billedPartyForStatement(
          { statement_type: r.statement_type as string, aggregator_id: (r.aggregator_id as string | null) ?? null, case_id: (r.case_id as string | null) ?? null, buyer_gstin: (r.buyer_gstin as string | null) ?? null },
          c,
          (r.aggregator ?? null) as Parameters<typeof billedPartyForStatement>[2]
        ),
        state,
        payments: rawPayments,
      });
    }
    if (rows.length < PAGE) break;
  }
  return out;
}
