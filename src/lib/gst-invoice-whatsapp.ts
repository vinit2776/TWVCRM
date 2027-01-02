import type { SupabaseClient } from "@supabase/supabase-js";
import { messaging, type InvoiceDocumentEntity } from "@/lib/whatsapp";
import { renderWhatsAppTemplate } from "@/lib/whatsapp-template-text";
import type { SendPreview } from "@/lib/send-preview";

/**
 * The WhatsApp copy of a GST invoice, sent alongside the email. The preview and
 * the send take the same values, so what staff check is what goes out.
 */
export interface GstInvoiceWhatsApp {
  to: string;
  customerName: string;
  invoiceNumber: string;
  amount: number;
}

/** The template's values, in order. It has no payment link: a tax invoice is a record, not a bill. */
const templateValues = (w: GstInvoiceWhatsApp): [string, string, string] =>
  [w.customerName, w.invoiceNumber, w.amount.toLocaleString("en-IN")];

export async function gstInvoiceWhatsAppPreview(w: GstInvoiceWhatsApp): Promise<NonNullable<SendPreview["whatsapp"]>> {
  const wa = await renderWhatsAppTemplate("gst_invoice_copy_doc", templateValues(w));
  return { to: w.to, document: `${w.invoiceNumber.replace(/\//g, "-")}.pdf`, ...wa };
}

/** Sends it and returns a plain-words problem, or null when MSG91 accepted it. Never throws. */
export async function sendGstInvoiceWhatsApp(
  admin: SupabaseClient,
  w: GstInvoiceWhatsApp,
  pdfPath: string,
  entity: InvoiceDocumentEntity,
): Promise<string | null> {
  try {
    const { data: signed } = await admin.storage.from("crm-documents").createSignedUrl(pdfPath, 3600);
    if (!signed?.signedUrl) return "The email went, but the WhatsApp did not: the PDF could not be opened.";
    const res = await messaging.gstInvoiceCopy(w.to, templateValues(w), signed.signedUrl, entity);
    return res.success ? null : `The email went, but the WhatsApp did not (${res.error || "MSG91 refused it"}).`;
  } catch (err) {
    console.error("[gst-invoice-whatsapp] send failed:", err instanceof Error ? err.message : err);
    return "The email went, but the WhatsApp did not.";
  }
}
