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
  /** Set when the case was sold under a billing profile. */
  billing_profile_id?: string | null;
  aggregator?: { billing_mode?: InvoiceType | null } | null;
}

/** Which invoice type a Virtual Office case really follows. Mirrors the
 *  resolution in src/lib/case-invoicing.ts: an aggregator-sourced case obeys
 *  its aggregator's mode (the case's own billing_mode is ignored, and defaults
 *  to proforma_first), a direct case carries its own. */
export function resolveCaseInvoiceType(c: CaseLike): { type: InvoiceType; source: "aggregator" | "case" } {
  if (c.case_source === "aggregator" && !c.billing_profile_id) {
    return { type: c.aggregator?.billing_mode === "proforma_first" ? "proforma_first" : "gst_direct", source: "aggregator" };
  }
  return { type: c.billing_mode === "gst_direct" ? "gst_direct" : "proforma_first", source: "case" };
}

/** What a statement row should say about its invoice type, and the hover text.
 *  `stamped` is the type recorded when the invoice was raised (billing_statements.invoice_type);
 *  `current` is today's setting and where it lives. The stamp wins, because the setting can be
 *  changed later; when the two differ the hover says so. No stamp (older invoices) falls back
 *  to today's setting. Returns null when there is no choice to show. */
export function describeInvoiceType(
  stamped: InvoiceType | null | undefined,
  current: { type: InvoiceType; from: string } | null,
): { type: InvoiceType; tip: string } | null {
  if (stamped) {
    const differs = current && current.type !== stamped
      ? ` ${current.from} is now set to ${INVOICE_TYPE_LABELS[current.type]}; that applies to new invoices only.`
      : "";
    return { type: stamped, tip: `${INVOICE_TYPE_HINTS[stamped]} Raised as ${INVOICE_TYPE_LABELS[stamped]}.${differs}` };
  }
  if (current) return { type: current.type, tip: `${INVOICE_TYPE_HINTS[current.type]} Set on ${current.from}.` };
  return null;
}
