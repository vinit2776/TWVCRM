/**
 * Tally receipts for deposits live in the private `crm-documents` bucket. The
 * saved value is a storage URL that does not open by itself, so every download
 * goes through our own route, which signs a short-lived link.
 */

export type DepositReceiptKind = "deposit" | "part" | "topup";

/** Where each kind of deposit keeps its receipt. */
export const RECEIPT_COLUMN: Record<DepositReceiptKind, { table: string; column: string }> = {
  deposit: { table: "proposals", column: "deposit_accounted_proof_path" },
  part: { table: "proposal_deposit_instalments", column: "accounted_proof_path" },
  topup: { table: "deposit_topups", column: "accounted_proof_path" },
};

/** The object path inside `crm-documents`, from a public or signed storage URL (or a bare path). */
export function receiptStoragePath(saved: string | null | undefined): string | null {
  if (!saved) return null;
  const marker = "/crm-documents/";
  const at = saved.indexOf(marker);
  const raw = at >= 0 ? saved.slice(at + marker.length) : /^https?:/i.test(saved) ? "" : saved;
  const path = decodeURIComponent(raw.split("?")[0]);
  return path || null;
}

export function depositReceiptHref(kind: DepositReceiptKind, id: string): string {
  return `/api/deposit-receipts/${kind}/${id}`;
}
