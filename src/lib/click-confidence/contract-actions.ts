import type { ClickAction } from "./actions";

/**
 * Contract page buttons. Wording from the button-tips mock, checked against
 * the routes on 18 Dec 2026: sign (initiate), email, PATCH status (accept,
 * reject, active, terminated), renew, extend, decline-renewal, exit start.
 */
export type ContractActionKey =
  | "sendForSigning"
  | "sendAgreement"
  | "accept"
  | "reject"
  | "activate"
  | "activateOverride"
  | "withdraw"
  | "renew"
  | "extend"
  | "decline"
  | "startExit";

/** Roles allowed to start Leegality e-signing (decision 3). The sign route enforces it too. */
export const CONTRACT_ESIGN_ROLES = ["admin", "manager", "sales_rep"] as const;

export function canStartESigning(role: string | null | undefined): boolean {
  return !!role && (CONTRACT_ESIGN_ROLES as readonly string[]).includes(role);
}

const FINISHES_LIVE = "The contract is signed, accepted and activated.";
const FINISHES_RENEWAL = "Before the end date it is renewed, or declined and exited.";

export const CONTRACT_ACTIONS: Record<ContractActionKey, ClickAction> = {
  sendForSigning: {
    key: "contract.send-for-signing",
    button: "Send for e-Signing",
    size: "tells",
    does: "Starts Leegality signing. The contract's status doesn't change.",
    whoIsTold: "Leegality emails the customer and the company signer, at the same time.",
    undo: "An admin can cancel it, until everyone has signed.",
    next: "Both sign; it records itself. Then press Accept.",
    finishes: FINISHES_LIVE,
  },
  sendAgreement: {
    key: "contract.send-agreement",
    button: "Send Agreement",
    size: "tells",
    does: "Emails the agreement and marks it Sent.",
    whoIsTold: "The customer by email. No WhatsApp.",
    undo: "An email can't be called back.",
    next: "They sign; upload the signed copy, then Accept.",
    finishes: FINISHES_LIVE,
  },
  accept: {
    key: "contract.accept",
    button: "Accept",
    size: "tells",
    does: "Marks it Accepted.",
    whoIsTold: "Nobody.",
    undo: "No undo. It can only go on to Active, or be ended.",
    next: "Activate once nothing blocks it.",
    finishes: FINISHES_LIVE,
  },
  reject: {
    key: "contract.reject",
    button: "Reject",
    size: "tells",
    does: "Marks it Rejected.",
    whoIsTold: "Nobody.",
    undo: "No undo. Rejected is final.",
    next: "Nothing. The contract is closed.",
    finishes: "The contract is closed.",
  },
  activate: {
    key: "contract.activate",
    button: "Activate",
    size: "final",
    does: "Makes it live: billing starts from the start date, and a WiFi voucher is made.",
    whoIsTold: "Nobody outside. On a renewal, IT gets an email to revoke the old vouchers.",
    undo: "No undo. Only Start exit ends it.",
    next: "Nothing until renewal opens, 45 days before the end.",
    finishes: FINISHES_LIVE,
  },
  activateOverride: {
    key: "contract.activate-override",
    button: "Activate with Override",
    size: "final",
    does: "Activates without the payment check. Your reason is logged.",
    whoIsTold: "Nobody outside. On a renewal, IT gets an email to revoke the old vouchers.",
    undo: "No undo. Only Start exit ends it.",
    next: "Collect what was skipped.",
    finishes: FINISHES_LIVE,
  },
  withdraw: {
    key: "contract.withdraw",
    button: "Withdraw",
    size: "final",
    does: "Ends a contract that never started. Its WiFi vouchers are revoked.",
    whoIsTold: "IT gets an email. The customer is not told.",
    undo: "No undo.",
    next: "Nothing.",
    finishes: "The contract is closed.",
  },
  renew: {
    key: "contract.renew",
    button: "Renew",
    size: "safe",
    does: "Makes a renewal draft and marks this one Renewal in Progress. A low escalation from a non-admin goes for approval.",
    whoIsTold: "Nobody.",
    undo: "Cancel Renewal.",
    next: "Finish the renewal draft: sign, accept, activate.",
    finishes: FINISHES_RENEWAL,
  },
  extend: {
    key: "contract.extend",
    button: "Extend",
    size: "tells",
    does: "Moves the end date later, up to 60 days in all. Rate and terms stay.",
    whoIsTold: "Nobody.",
    undo: "No undo.",
    next: "Renew or Decline before the new end date.",
    finishes: FINISHES_RENEWAL,
  },
  decline: {
    key: "contract.decline",
    button: "Decline",
    size: "tells",
    does: "Records that it won't be renewed, with your reason.",
    whoIsTold: "Nobody.",
    undo: "No undo.",
    next: "Start the exit before the end date.",
    finishes: FINISHES_RENEWAL,
  },
  startExit: {
    key: "contract.start-exit",
    button: "Start exit",
    size: "safe",
    does: "Opens the exit: notice, inspection, deposit settlement.",
    whoIsTold: "Staff get an in-app notice. The customer is not told.",
    undo: "Cancel the exit while it is in notice (reason needed).",
    next: "Work through the exit page.",
    finishes: "The exit is completed and the deposit settled.",
  },
};
