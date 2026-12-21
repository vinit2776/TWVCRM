/**
 * Withdrawing a proposal: the offer stands cancelled, every payment link on it
 * stops working, and it can never be revived. If the customer still wants
 * space, a new proposal is made.
 *
 * Owner rules (21 Dec 2026):
 *   - admin, manager and sales rep can withdraw;
 *   - blocked while a contract made from it is live or still a draft; a
 *     terminated, expired or rejected contract does not block it;
 *   - money already received does not block it; the proposal is flagged so
 *     accounts refund it.
 */

export const WITHDRAW_PROPOSAL_ROLES = ["admin", "manager", "sales_rep"] as const;

export function canWithdrawProposal(role: string | null | undefined): boolean {
  return !!role && (WITHDRAW_PROPOSAL_ROLES as readonly string[]).includes(role);
}

/** Contract statuses that no longer hold the proposal open. */
export const CLOSED_CONTRACT_STATUSES = ["terminated", "expired", "rejected"] as const;

/** Proposal statuses that are already closed for good. */
export const FINAL_PROPOSAL_STATUSES = ["withdrawn", "superseded"] as const;

export function isClosedForGood(status: string | null | undefined): boolean {
  return (FINAL_PROPOSAL_STATUSES as readonly string[]).includes(status ?? "");
}

export interface WithdrawCheckInput {
  status: string | null | undefined;
  contracts: Array<{ contract_number: string | null; status: string | null }>;
}

/** Why this proposal can't be withdrawn, or null when it can. */
export function withdrawBlockedReason(input: WithdrawCheckInput): string | null {
  if (input.status === "withdrawn") return "This proposal is already withdrawn.";
  if (input.status === "superseded") {
    return "This proposal was replaced by a revision, and its payment links are already cancelled. Withdraw the latest revision instead.";
  }
  const holding = input.contracts.find(
    (c) => !(CLOSED_CONTRACT_STATUSES as readonly string[]).includes(c.status ?? ""),
  );
  if (holding) {
    const name = holding.contract_number || "A contract";
    const state = holding.status === "draft" ? "still a draft" : `${holding.status}`;
    return `${name} was made from this proposal and is ${state}. Cancel or terminate the contract first.`;
  }
  return null;
}

export interface MoneyReceivedInput {
  deposit_payment_status?: string | null;
  deposit_payment_amount?: number | string | null;
  /** Sum of paid deposit parts, when the deposit was collected in parts. */
  deposit_parts_paid?: number;
  payment_status?: string | null;
  payment_amount?: number | string | null;
  /** Sum of payments recorded on the first-month proforma statement. */
  first_invoice_paid?: number;
}

/** Money already received on the proposal, which must be refunded once it is withdrawn. */
export function moneyReceived(input: MoneyReceivedInput): number {
  const deposit = input.deposit_payment_status === "paid"
    ? Number(input.deposit_payment_amount || 0) || Number(input.deposit_parts_paid || 0)
    : Number(input.deposit_parts_paid || 0);
  const firstInvoice = Math.max(
    input.payment_status === "paid" ? Number(input.payment_amount || 0) : 0,
    Number(input.first_invoice_paid || 0),
  );
  return Math.round((deposit + firstInvoice) * 100) / 100;
}
