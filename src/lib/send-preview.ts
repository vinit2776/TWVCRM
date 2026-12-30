/**
 * What a send will put in front of the customer, returned by a send route in
 * its preview mode and shown by SendPreviewPanel before anyone presses Send.
 * A route builds it with the same code it sends with, so the preview can't
 * drift from what goes out.
 */
export interface SendPreview {
  email?: {
    to: string;
    cc: string[];
    subject: string;
    html: string;
    attachments: string[];
  };
  whatsapp?: {
    to: string;
    /** The message word for word, or null when MSG91's wording couldn't be read. */
    text: string | null;
    /** File name of the PDF sent with it, if any. */
    document?: string;
    approved: boolean;
    problem?: string;
  };
  /** A sentence about Razorpay's own messages, when the send can trigger them. */
  razorpay?: string;
  /** Pressing the button would do nothing at all right now: why, in plain words. The button is disabled. */
  blocked?: string;
}

/**
 * Reads a send route's answer to `{ preview: true }`.
 * A 4xx is the route refusing (unpaid, voided, not allowed). The real send runs
 * the same checks, so it would be refused too: that is `blocked`, not a preview
 * that failed to load. Only for sends whose preview and send bodies are the same.
 */
export function readPreviewResponse(
  status: number,
  json: { preview?: SendPreview | null; previewUnavailable?: string; error?: string } | null,
): { preview: SendPreview; error: null } | { preview: null; error: string } {
  const ok = status >= 200 && status < 300;
  if (ok && json?.preview) return { preview: json.preview, error: null };
  if (status >= 400 && status < 500 && json?.error) return { preview: { blocked: json.error }, error: null };
  return { preview: null, error: json?.previewUnavailable || json?.error || `HTTP ${status}` };
}

/** The channels a preview will use, for the Send button's label. */
export function sendChannelsLabel(p: SendPreview | null): string {
  const ch = [p?.email ? "email" : null, p?.whatsapp ? "WhatsApp" : null].filter(Boolean);
  return ch.length ? `Send by ${ch.join(" + ")}` : "Send";
}

/**
 * Razorpay messages the customer itself (SMS + email, and its own reminders)
 * when a payment link is made with notifications on. Those messages can't be
 * previewed or logged here, so every send that may make a new link says so.
 * Owner decision 22 Dec 2026: keep Razorpay's messages, but always disclose them.
 */
export const RAZORPAY_NEW_LINK_NOTE =
  "If this makes a new payment link, Razorpay also texts and emails it to the customer, and may send its own reminders. Those messages come from Razorpay and aren't shown here.";
