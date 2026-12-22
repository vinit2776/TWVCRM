import type { ClickAction } from "./actions";

/**
 * Tally Inbox buttons. Checked against the routes on 15 Dec 2026:
 *   inbox-send, resend-gst-invoice, inbox-complete, inbox-reopen, payment,
 *   payment/[paymentId]/reverse, upload-gst-invoice (replace), upload-credit-note,
 *   waive-gst, and the booking-gst-tasks equivalents.
 */
export type TallyInboxActionKey =
  | "sendInvoice"
  | "resendEmail"
  | "replaceInvoice"
  | "recordPayment"
  | "markAccounted"
  | "reopenAccounted"
  | "uploadCreditNote"
  | "recategorizeDeposit"
  | "bookingSend"
  | "bookingMarkComplete"
  | "bookingVoid";

export const TALLY_INBOX_ACTIONS: Record<TallyInboxActionKey, ClickAction> = {
  sendInvoice: {
    key: "tally-inbox.send",
    button: "Send / Retry send",
    size: "tells",
    does: "Emails the uploaded GST invoice PDF to the customer. If the bill is unpaid, a Razorpay payment link goes in the same email.",
    whoIsTold: "The customer, at their email and the billing emails saved on the lead, plus any extra address you add. If the bill is unpaid and a new payment link is made, Razorpay also texts and emails it and may send its own reminders.",
    undo: "An email can't be called back. If the invoice is wrong, use Replace invoice: the customer gets the corrected file.",
    next: "Unpaid: wait for the payment, then record it here. Already paid: enter it in Tally, then press Mark as accounted.",
    finishes: "Unpaid: recording the full payment closes the row. Already paid: Mark as accounted.",
  },
  resendEmail: {
    key: "tally-inbox.resend",
    button: "Resend email",
    size: "tells",
    does: "Sends the same GST invoice email to the customer again. Nothing else changes.",
    whoIsTold: "The customer, at the same addresses as before.",
    undo: "An email can't be called back.",
    next: "Nothing. The row stays closed.",
    finishes: "This row is already finished.",
  },
  replaceInvoice: {
    key: "tally-inbox.replace",
    button: "Replace invoice",
    size: "tells",
    does: "Opens the form to upload a corrected invoice from Tally. Nothing changes until you finish both steps in the form.",
    whoIsTold: "When you finish: the customer gets the corrected file, and if the bill is unpaid Razorpay also texts and emails the new payment link. Opening the form tells nobody.",
    undo: "Replace it again with the right file.",
    next: "Choose the new PDF, type its invoice number, then type the number again in the red box to confirm.",
    finishes: "The corrected invoice reaches the customer.",
  },
  recordPayment: {
    key: "tally-inbox.record-payment",
    button: "Record payment",
    size: "final",
    does: "Records money the customer paid by bank transfer, UPI or cheque against this bill. Choosing deposit adjustment sends a request for approval instead.",
    whoIsTold: "Nobody, unless you tick the box to tell the customer about a deposit adjustment.",
    undo: "You can't undo it here. An admin can reverse a payment from the statement on the Billing page.",
    next: "Full amount: the row closes by itself. Part paid: record the rest when it arrives. Enter the receipt in Tally as usual.",
    finishes: "Recording the full amount.",
  },
  markAccounted: {
    key: "tally-inbox.mark-accounted",
    button: "Mark as accounted",
    size: "final",
    does: "Closes this row. Use it when the customer already paid against the proforma, the GST invoice has gone out, and both are entered in Tally. The row moves to Closed.",
    whoIsTold: "Nobody.",
    undo: "Only an admin can reopen it, from the Closed tab.",
    next: "Nothing. This is the last step.",
    finishes: "This click finishes it.",
  },
  reopenAccounted: {
    key: "tally-inbox.reopen",
    button: "Reopen",
    size: "safe",
    does: "Puts a row that was marked as accounted back to the step it was on before, so it shows in the open list again.",
    whoIsTold: "Nobody. The reopen is recorded in the row's history.",
    undo: "Mark it as accounted again.",
    next: "Fix what was missed, then mark it as accounted again.",
    finishes: "Mark as accounted.",
  },
  uploadCreditNote: {
    key: "tally-inbox.credit-note",
    button: "Upload credit note",
    size: "final",
    does: "Saves the credit note from Tally and cancels this GST invoice. Any live payment link on it is cancelled.",
    whoIsTold: "Nobody. The customer is not emailed by this step.",
    undo: "No. A cancelled invoice stays cancelled; raise a new one if needed.",
    next: "Nothing on this row.",
    finishes: "This click finishes the cancellation.",
  },
  recategorizeDeposit: {
    key: "tally-inbox.recategorize",
    button: "Mark as deposit — no GST",
    size: "final",
    does: "Marks this bill as a security deposit, so no GST invoice is needed, and closes the row.",
    whoIsTold: "Nobody.",
    undo: "No undo exists.",
    next: "Nothing on this row.",
    finishes: "This click finishes it.",
  },
  bookingSend: {
    key: "tally-inbox.booking-send",
    button: "Save & send",
    size: "tells",
    does: "Emails the uploaded GST invoice PDF for this booking to the customer.",
    whoIsTold: "The customer, at their email and the billing emails on the lead, plus any extra address you add.",
    undo: "An email can't be called back. Upload a corrected invoice if it was wrong.",
    next: "The row closes once the invoice is sent.",
    finishes: "Sending the invoice.",
  },
  bookingMarkComplete: {
    key: "tally-inbox.booking-complete",
    button: "Mark as done",
    size: "final",
    does: "Closes this booking's row without emailing the customer. Only works once the GST invoice is uploaded.",
    whoIsTold: "Nobody.",
    undo: "There is no reopen for booking rows yet.",
    next: "Nothing. This is the last step.",
    finishes: "This click finishes it.",
  },
  bookingVoid: {
    key: "tally-inbox.booking-void",
    button: "Void",
    size: "final",
    does: "Takes this booking out of the GST worklist. Use it only when no GST invoice should be raised.",
    whoIsTold: "Nobody.",
    undo: "No undo exists.",
    next: "Nothing on this row.",
    finishes: "This click finishes it.",
  },
};
