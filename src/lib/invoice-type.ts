export type InvoiceType = "proforma_first" | "gst_direct";

export const INVOICE_TYPE_LABELS: Record<InvoiceType, string> = {
  proforma_first: "Proforma First",
  gst_direct: "GST Direct",
};

export const INVOICE_TYPE_HINTS: Record<InvoiceType, string> = {
  proforma_first: "Proforma with a payment link goes first; the GST invoice follows once paid.",
  gst_direct: "The GST invoice goes out first, before payment; payment is collected after.",
};

export const INVOICE_TYPE_COLORS: Record<InvoiceType, string> = {
  proforma_first: "bg-teal-50 text-teal-800 border-teal-200",
  gst_direct: "bg-violet-50 text-violet-800 border-violet-200",
};

interface CaseLike {
  case_source?: string | null;
  billing_mode?: InvoiceType | null;
  aggregator?: { billing_mode?: InvoiceType | null } | null;
}

/** Which invoice type a Virtual Office case really follows. Mirrors the
 *  resolution in src/lib/case-invoicing.ts: an aggregator-sourced case obeys
 *  its aggregator's mode (the case's own billing_mode is ignored, and defaults
 *  to proforma_first), a direct case carries its own. */
export function resolveCaseInvoiceType(c: CaseLike): { type: InvoiceType; source: "aggregator" | "case" } {
  if (c.case_source === "aggregator") {
    return { type: c.aggregator?.billing_mode === "proforma_first" ? "proforma_first" : "gst_direct", source: "aggregator" };
  }
  return { type: c.billing_mode === "gst_direct" ? "gst_direct" : "proforma_first", source: "case" };
}
