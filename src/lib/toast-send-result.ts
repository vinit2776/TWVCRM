import { toast } from "sonner";

/** Success toast for a clean send; a warning that stays up longer when part of it failed. */
export function toastSendResult(warnings: string[] | null | undefined, success: string) {
  if (warnings && warnings.length > 0) {
    toast.warning("This send had a problem", { description: warnings.join(" "), duration: 20000 });
  } else {
    toast.success(success);
  }
}

/**
 * Result of generate-gst-invoice. On hold, on standby or routed to Tally it
 * answers success without an invoice, which must not read as one being sent.
 */
export function toastGstGenerateResult(json: {
  invoiceNumber?: string | null;
  emailedTo?: string | null;
  message?: string;
  warnings?: string[];
}) {
  if (!json.invoiceNumber) {
    toast.info(json.message || "Handed to Tally. The invoice is emailed once Tally returns it.");
    return;
  }
  toastSendResult(
    json.warnings,
    json.emailedTo ? `GST invoice ${json.invoiceNumber} sent to ${json.emailedTo}` : `GST invoice ${json.invoiceNumber} generated. No email was sent.`,
  );
}
