import type { ClickAction } from "./actions";

/**
 * Proposal page buttons. Checked against the routes on 18 Dec 2026:
 *   email, accept, revise, deposit-link (deposit email), deposit-payment,
 *   send-invoice (first-month proforma), payment, and PATCH status.
 *
 * Every payment link is made with Razorpay's own SMS and email switched on,
 * so wherever a link goes out the customer also hears from Razorpay.
 */
export type ProposalActionKey =
  | "sendProposal"
  | "accept"
  | "reject"
  | "revise"
  | "withdraw"
  | "depositEmail"
  | "recordBankTransfer"
  | "sendProforma"
  | "recordPaymentReceived"
  | "createContract";

/** Roles the revise route accepts. Others don't see the button. */
export const PROPOSAL_REVISE_ROLES = ["admin", "manager", "sales_rep"] as const;

export function canReviseProposal(role: string | null | undefined): boolean {
  return !!role && (PROPOSAL_REVISE_ROLES as readonly string[]).includes(role);
}

const FINISHES_PAID = "The deposit and the first month are paid, then Sales makes the contract.";

export const PROPOSAL_ACTIONS: Record<ProposalActionKey, ClickAction> = {
  sendProposal: {
    key: "proposal.send",
    button: "Send Proposal",
    size: "tells",
    does: "Emails the proposal PDF and marks it Sent.",
    whoIsTold: "The customer by email. WhatsApp too, if you tick “Also send via WhatsApp”.",
    undo: "An email can't be called back. To change the terms, press Revise.",
    next: "The customer opens it, then ask for the deposit.",
    finishes: FINISHES_PAID,
  },
  accept: {
    key: "proposal.accept",
    button: "Accept",
    size: "tells",
    does: "Marks it Accepted. Accept & Send also makes the Razorpay deposit link and sends the booking confirmation; Accept only tells nobody.",
    whoIsTold: "Accept & Send: the customer by email and WhatsApp. If a new deposit link is made, Razorpay also texts and emails it. Accept only: nobody.",
    undo: "There is no button to un-accept. An admin can cancel the deposit link.",
    next: "The customer pays the deposit. Then send the first month's proforma.",
    finishes: FINISHES_PAID,
  },
  reject: {
    key: "proposal.reject",
    button: "Reject",
    size: "tells",
    does: "Marks it Rejected, with your reason.",
    whoIsTold: "Nobody.",
    undo: "There is no button to undo it, but a rejected proposal can still be edited and sent again.",
    next: "Nothing. The proposal is closed.",
    finishes: "The proposal is closed.",
  },
  revise: {
    key: "proposal.revise",
    button: "Revise",
    size: "final",
    does: "Makes a new draft (R2) and closes this one. An unpaid first-month proforma is voided and its payment links stop working.",
    whoIsTold: "Nobody, but the payment links the customer already has stop working.",
    undo: "No undo. This proposal stays closed.",
    next: "Edit the new draft and send it.",
    finishes: FINISHES_PAID,
  },
  withdraw: {
    key: "proposal.withdraw",
    button: "Withdraw",
    size: "final",
    does: "Cancels the offer for good. Every payment link on it stops working, open deposit parts are cancelled, and an unpaid first-month proforma is voided. Money already received is flagged for refund.",
    whoIsTold: "Accounts, if money was received. The customer is not emailed, but their payment links stop working and the proposal link says it was withdrawn.",
    undo: "No undo. A withdrawn proposal can't be revived; make a new proposal if needed.",
    next: "Nothing on this proposal. Accounts refunds any money received.",
    finishes: "The proposal is closed.",
  },
  depositEmail: {
    key: "proposal.deposit-email",
    button: "Preview & Send Deposit Email",
    size: "tells",
    does: "Makes or reuses the Razorpay deposit link, sets its due date, and emails it. Preview and Download send nothing.",
    whoIsTold: "The customer by email (CC optional), and WhatsApp if they have a mobile. If a new deposit link is made, Razorpay also texts and emails it.",
    undo: "An email can't be called back. An admin can cancel the link.",
    next: "Wait for the deposit. Paid through the link, it records itself; by bank transfer, press Record Bank Transfer.",
    finishes: FINISHES_PAID,
  },
  recordBankTransfer: {
    key: "proposal.record-bank-transfer",
    button: "Record Bank Transfer",
    size: "final",
    does: "Marks the security deposit paid.",
    whoIsTold: "The customer gets a “deposit received” email.",
    undo: "No undo. There is no reverse for a deposit recorded here, so check the amount and reference first.",
    next: "Send the first month's proforma, if it hasn't gone.",
    finishes: FINISHES_PAID,
  },
  sendProforma: {
    key: "proposal.send-proforma",
    button: "Preview & Send Proforma Invoice",
    size: "tells",
    does: "Makes the first-month proforma and emails it with a Razorpay link. Revise & Resend voids the earlier one. Preview sends nothing.",
    whoIsTold: "The customer by email, and WhatsApp if they have a mobile. If a new payment link is made, Razorpay also texts and emails it and may send its own reminders.",
    undo: "An email can't be called back. Revise & Resend replaces it, or an admin voids the statement.",
    next: "Wait for the payment. Paid through the link, it records itself.",
    finishes: FINISHES_PAID,
  },
  recordPaymentReceived: {
    key: "proposal.record-payment",
    button: "Record Payment Received",
    size: "final",
    does: "Records money paid by transfer against the first-month proforma.",
    whoIsTold: "Nobody.",
    undo: "An admin can reverse the payment from the statement.",
    next: "When the deposit and first month are both in, Sales makes the contract.",
    finishes: FINISHES_PAID,
  },
  createContract: {
    key: "proposal.create-contract",
    button: "Create Contract",
    size: "safe",
    does: "Makes a draft contract from this proposal.",
    whoIsTold: "Nobody.",
    undo: "Delete the draft from the contract page.",
    next: "Send it for signing.",
    finishes: "The contract is signed, accepted and activated.",
  },
};
