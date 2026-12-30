/**
 * How a statement's GST invoice is emailed again.
 *
 * - `tally`: the PDF accounts uploaded from Tally (`resend-gst-invoice`).
 * - `crm`: the older PDF this CRM made (`gst-invoice-email`).
 *
 * Some statements hold both, as two different files. The Tally upload is the
 * official one and the one the PDF button opens, so it always wins.
 */
export type GstResendSource = "tally" | "crm";

export function gstResendSource(s: {
  gst_invoice_number: string | null;
  gst_invoice_path: string | null;
  voided_at: string | null;
  hasTallyUpload: boolean;
}): GstResendSource | null {
  if (!s.gst_invoice_number || s.voided_at) return null;
  if (s.hasTallyUpload) return "tally";
  return s.gst_invoice_path ? "crm" : null;
}

/** Who may email a GST invoice again. Owner decision 31 Dec 2026: managers and sales reps too, Tally uploads included. */
const GST_RESEND_ROLES: readonly string[] = ["admin", "manager", "accounts", "sales_rep"];

export function canResendGst(role: string | null | undefined): boolean {
  return !!role && GST_RESEND_ROLES.includes(role);
}

/** The route and body for a resend, shared by the preview and the send so they can't differ. */
export function gstResendRequest(statementId: string, source: GstResendSource, leadEmail: string): { url: string; body: Record<string, unknown> } {
  return source === "tally"
    ? { url: `/api/billing-statements/${statementId}/resend-gst-invoice`, body: {} }
    : { url: `/api/billing-statements/${statementId}/gst-invoice-email`, body: { recipients: [leadEmail] } };
}

/** The same, when staff pick the recipients and may add WhatsApp (Billing, GST tab). */
export function gstResendToRequest(statementId: string, source: GstResendSource, recipients: string[], whatsApp: boolean): { url: string; body: Record<string, unknown> } {
  const { url } = gstResendRequest(statementId, source, "");
  return { url, body: { [source === "tally" ? "to" : "recipients"]: recipients, send_via_whatsapp: whatsApp } };
}
