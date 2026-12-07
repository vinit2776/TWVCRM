import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The invoice a case's Leave & License agreement quotes. Proforma First quotes
 * the CRM's own statement number, which exists as soon as the invoice does. GST
 * Direct quotes the number accounts uploads from Tally, so there is none until
 * then. A later GST invoice on a proforma case does not change the reference.
 */
export interface InvoiceRef {
  number: string;
  /** YYYY-MM-DD */
  date: string;
}

export type FeeDisplay = "amount" | "invoice";

export interface InvoiceFields {
  agreement_fee_display: FeeDisplay;
  /** How the case is printed; decides the layout. */
  print_format: string | null;
  invoice_ref_number: string | null;
  invoice_ref_date: string | null;
}

export const INVOICE_NUMBER_PLACEHOLDER = "XXXXX";
export const INVOICE_DATE_PLACEHOLDER = "XXXX";

export const FINAL_COPY_NEEDS_INVOICE =
  "This agreement quotes the invoice number, and there is no invoice number yet. Raise the invoice (or upload the GST invoice), then try again.";

/** A final copy must never carry the placeholder. */
export function missingInvoiceRef(variables: unknown): boolean {
  const v = (variables ?? {}) as Partial<InvoiceFields>;
  return v.agreement_fee_display === "invoice" && !v.invoice_ref_number;
}

export function pickInvoiceRef(input: {
  billingMode: "proforma_first" | "gst_direct";
  statement: { statement_number: string | null; finalized_at: string | null; created_at: string } | null;
  upload: { tally_invoice_number: string | null; invoice_date: string | null } | null;
}): InvoiceRef | null {
  const { billingMode, statement, upload } = input;
  if (!statement) return null;
  if (billingMode === "gst_direct") {
    return upload?.tally_invoice_number && upload.invoice_date
      ? { number: upload.tally_invoice_number, date: upload.invoice_date }
      : null;
  }
  if (!statement.statement_number) return null;
  // The date in India, where the invoice is dated.
  const when = new Date(statement.finalized_at ?? statement.created_at);
  return { number: statement.statement_number, date: when.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) };
}

interface CaseRow {
  case_source: string | null;
  billing_mode: string | null;
  agreement_fee_display: string | null;
  agreement_print_format: string | null;
  metadata: { renewal_billing_statement_id?: string | null } | null;
  aggregator: { billing_mode?: string | null } | null;
}

/** The fee fields for a case's agreement, read from the case and its live invoice. */
export async function loadInvoiceFields(db: SupabaseClient, caseId: string): Promise<InvoiceFields> {
  const { data, error } = await db
    .from("cases")
    .select("case_source, billing_mode, agreement_fee_display, agreement_print_format, metadata, aggregator:aggregators!cases_aggregator_id_fkey(billing_mode)")
    .eq("id", caseId)
    .maybeSingle();
  // Falling back to "amount" would print the fee on an agreement that must not carry it.
  if (error || !data) throw new Error(`Could not read the case for its invoice details: ${error?.message ?? "not found"}`);
  const kase = data as unknown as CaseRow;

  // Same rule as computeCaseInvoice.
  const billingMode: "proforma_first" | "gst_direct" = kase.case_source === "aggregator"
    ? (kase.aggregator?.billing_mode === "proforma_first" ? "proforma_first" : "gst_direct")
    : (kase.billing_mode === "gst_direct" ? "gst_direct" : "proforma_first");

  // A renewed term is billed by the renewal statement, not by a case invoice.
  const renewalId = kase.metadata?.renewal_billing_statement_id;
  let query = db.from("billing_statements").select("id, statement_number, finalized_at, created_at").is("voided_at", null);
  query = renewalId ? query.eq("id", renewalId) : query.eq("case_id", caseId).eq("statement_type", "vo_case");
  const { data: statements, error: statementError } = await query.order("created_at", { ascending: false }).limit(1);
  if (statementError) throw new Error(`Could not read the case invoice: ${statementError.message}`);
  const statement = statements?.[0] ?? null;

  let upload = null;
  if (statement && billingMode === "gst_direct") {
    const { data: uploads, error: uploadError } = await db
      .from("gst_invoice_uploads")
      .select("tally_invoice_number, invoice_date")
      .eq("billing_statement_id", statement.id)
      .is("superseded_by", null)
      .order("uploaded_at", { ascending: false })
      .limit(1);
    if (uploadError) throw new Error(`Could not read the GST invoice: ${uploadError.message}`);
    upload = uploads?.[0] ?? null;
  }

  const ref = pickInvoiceRef({ billingMode, statement, upload });
  return {
    agreement_fee_display: kase.agreement_fee_display === "invoice" ? "invoice" : "amount",
    print_format: kase.agreement_print_format ?? null,
    invoice_ref_number: ref?.number ?? null,
    invoice_ref_date: ref?.date ?? null,
  };
}
