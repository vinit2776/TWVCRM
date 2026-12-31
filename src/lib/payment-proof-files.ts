/**
 * Payment proofs live in the private `crm-documents` bucket. The saved value is
 * a storage URL (or a bare path) that does not open by itself, so every view
 * goes through our own route, which signs a short-lived link.
 */

export type PaymentProofKind = "proposal" | "deposit" | "part" | "topup" | "credit" | "exception" | "transfer" | "usage";

/** Where each kind keeps its proof. */
export const PROOF_COLUMN: Record<PaymentProofKind, { table: string; column: string }> = {
  proposal: { table: "proposals", column: "payment_screenshot_url" },
  deposit: { table: "proposals", column: "deposit_payment_screenshot_url" },
  part: { table: "proposal_deposit_instalments", column: "payment_screenshot_url" },
  topup: { table: "deposit_topups", column: "proof_path" },
  credit: { table: "proposals", column: "deposit_credit_proof_url" },
  exception: { table: "proposals", column: "deposit_exception_proof_url" },
  transfer: { table: "exit_settlements", column: "transfer_proof_url" },
  usage: { table: "usage_charges", column: "proof_path" },
};

export function paymentProofHref(kind: PaymentProofKind, id: string): string {
  return `/api/payment-proofs/${kind}/${id}`;
}
