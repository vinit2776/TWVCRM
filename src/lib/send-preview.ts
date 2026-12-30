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
