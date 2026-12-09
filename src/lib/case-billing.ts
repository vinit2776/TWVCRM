import { resolveCaseBilling, type BillTo, type CaseBillingInput, type PaymentTiming } from "@/lib/vo-billing-profile";
import type { InvoiceType } from "@/lib/invoice-type";

/**
 * How one case is billed, for every rule that depends on it: payment before
 * signing, activation, invoicing and renewal. A case sold under a billing
 * profile keeps those terms even if the partner's settings change later.
 *
 * A query feeding this must select CASE_BILLING_COLUMNS. Without
 * billing_profile_id a case silently falls back to the partner's current
 * settings, which is the mistake this exists to prevent.
 */
export const CASE_BILLING_COLUMNS = "aggregator_id, billing_profile_id, payment_timing, billing_mode, bill_to";
export const CASE_BILLING_SELECT = `${CASE_BILLING_COLUMNS}, aggregator:aggregators!cases_aggregator_id_fkey(billing_method, billing_mode)`;

interface AggregatorLike {
  billing_method?: string | null;
  billing_mode?: string | null;
}

export interface CaseBillingRow {
  aggregator_id?: string | null;
  billing_profile_id?: string | null;
  payment_timing?: string | null;
  billing_mode?: string | null;
  bill_to?: string | null;
  // Supabase types an embed as an array in some selects.
  aggregator?: AggregatorLike | AggregatorLike[] | null;
}

export interface CaseBilling {
  timing: PaymentTiming | null;
  /** Billed in arrears: signing and activation don't wait for payment. */
  postpaid: boolean;
  /** Pays before the case goes live (direct clients and prepaid). */
  paysUpfront: boolean;
  invoiceType: InvoiceType;
  billTo: BillTo | null;
  fromProfile: boolean;
}

export function caseBillingOf(row: CaseBillingRow): CaseBilling {
  const aggregator = Array.isArray(row.aggregator) ? row.aggregator[0] ?? null : row.aggregator ?? null;
  const resolved = resolveCaseBilling(
    {
      aggregator_id: row.aggregator_id ?? null,
      billing_profile_id: row.billing_profile_id ?? null,
      payment_timing: row.payment_timing ?? null,
      billing_mode: row.billing_mode ?? null,
      bill_to: row.bill_to ?? null,
    } as CaseBillingInput,
    aggregator as Parameters<typeof resolveCaseBilling>[1],
  );
  return {
    timing: resolved.timing,
    postpaid: resolved.timing === "postpaid",
    paysUpfront: resolved.timing === "prepaid",
    // The long-standing fallbacks: direct clients start with a proforma, partner cases with GST Direct.
    invoiceType: resolved.invoiceType ?? (resolved.source === "direct" ? "proforma_first" : "gst_direct"),
    billTo: resolved.billTo,
    fromProfile: resolved.source === "case_snapshot",
  };
}
