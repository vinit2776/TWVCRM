import type { ClickAction } from "./actions";

/**
 * Billing statement buttons. Checked against the routes on 18 Dec 2026:
 *   finalize-and-send, send-proforma, reissue-payment-link, void,
 *   payment (+ reverse), and PATCH status / revert_to_draft on the statement.
 *
 * Every payment link is made with Razorpay's own SMS and email switched on,
 * so wherever a link goes out the customer also hears from Razorpay.
 */
export type BillingActionKey =
  | "reviewSend"
  | "sendProforma"
  | "resendProforma"
  | "finalize"
  | "revertToDraft"
  | "recordPayment"
  | "voidReissue"
  | "generateGst"
  | "resendGst";

/** Roles that may finalize a statement. Finalizing texts the customer, so it matches the other billing sends. */
export const STATEMENT_FINALIZE_ROLES = ["admin", "manager", "accounts", "sales_rep"] as const;

export function canFinalizeStatement(role: string | null | undefined): boolean {
  return !!role && (STATEMENT_FINALIZE_ROLES as readonly string[]).includes(role);
}

const FINISHES_PAID = "The customer pays in full. Paying through the link records itself; a transfer is recorded here.";

export const BILLING_ACTIONS: Record<BillingActionKey, ClickAction> = {
  reviewSend: {
    key: "billing.review-send",
    button: "Review & send",
    size: "tells",
    does: "A draft is finalized, then the proforma is emailed with a Razorpay payment link. If sending fails, it goes back to draft. Contracts billed through Tally go to the Tally Inbox instead.",
    whoIsTold: "The customer by email. If a new payment link is made, Razorpay also texts and emails it and may send its own reminders. Billed through Tally: nobody yet.",
    undo: "An email can't be called back. An admin or manager can revert it to draft; after that, an admin can void it.",
    next: "Wait for the payment.",
    finishes: FINISHES_PAID,
  },
  generateGst: {
    key: "billing.generate-gst",
    button: "Generate & Send GST Invoice",
    size: "final",
    does: "Makes the official GST tax invoice with the next invoice number and emails it to the customer. The bill is marked exported.",
    whoIsTold: "The customer by email, with a copy to every admin and accounts user.",
    undo: "It can't be undone here. A tax invoice is corrected with a credit note.",
    next: "Nothing. The bill is already paid.",
    finishes: "The invoice reaches the customer.",
  },
  resendGst: {
    key: "billing.resend-gst",
    button: "Resend Email",
    size: "tells",
    does: "Emails the same GST invoice again. Nothing else changes.",
    whoIsTold: "The customer, at the addresses shown in the preview.",
    undo: "An email can't be called back.",
    next: "Nothing.",
    finishes: "The email goes out.",
  },
  sendProforma: {
    key: "billing.send-proforma",
    button: "Send Proforma + Payment Link",
    size: "tells",
    does: "Emails the proforma with its Razorpay payment link.",
    whoIsTold: "The customer by email. If a new payment link is made, Razorpay also texts and emails it and may send its own reminders.",
    undo: "An email can't be called back.",
    next: "Wait for the payment.",
    finishes: FINISHES_PAID,
  },
  resendProforma: {
    key: "billing.resend-proforma",
    button: "Resend Proforma",
    size: "tells",
    does: "Sends the proforma again, with the same payment link or a new one. A new link cancels the old one.",
    whoIsTold: "The customer, at the same addresses. A new link also comes with Razorpay's own SMS and email, and its reminders.",
    undo: "An email can't be called back.",
    next: "Wait for the payment.",
    finishes: FINISHES_PAID,
  },
  finalize: {
    key: "billing.finalize",
    button: "Finalize",
    size: "tells",
    does: "Locks the draft so its lines can't change. Nothing is emailed.",
    whoIsTold: "The customer gets a WhatsApp that their statement is ready, if a mobile number is on file. No SMS and no email.",
    undo: "An admin or manager can revert it to draft. The message can't be called back.",
    next: "Send the proforma with Review & send.",
    finishes: FINISHES_PAID,
  },
  revertToDraft: {
    key: "billing.revert-to-draft",
    button: "Revert to Draft",
    size: "safe",
    does: "Puts a finalized statement back to draft so its lines can be changed.",
    whoIsTold: "Nobody.",
    undo: "Finalize it again.",
    next: "Fix it, then Review & send.",
    finishes: FINISHES_PAID,
  },
  recordPayment: {
    key: "billing.record-payment",
    button: "Record Payment",
    size: "final",
    does: "Records money paid by transfer, UPI or cheque. Paying in full closes the statement and may make its GST invoice.",
    whoIsTold: "Nobody.",
    undo: "An admin can reverse it from this statement. A Razorpay payment is refunded in Razorpay instead.",
    next: "Part paid: record the rest when it arrives.",
    finishes: FINISHES_PAID,
  },
  voidReissue: {
    key: "billing.void",
    button: "Void & Re-issue",
    size: "final",
    does: "Voids this statement, frees its usage charges, cancels its payment link, and makes a fresh draft to correct. Not allowed once a payment is recorded.",
    whoIsTold: "Nobody. The payment link the customer has stops working.",
    undo: "No undo. Correct the new draft instead.",
    next: "Fix the new draft, then Review & send it.",
    finishes: "The corrected statement is sent and paid.",
  },
};
