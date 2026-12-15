/**
 * Voucher replacement approvals. A rep asks, an Admin or Manager approves on the
 * Approvals page (approval_requests), then the rep completes the replacement once.
 * Shared by the request route, the replace route and the dialog.
 */

export const VOUCHER_REPLACEMENT_APPROVAL_TYPE = "voucher_replacement";
export const VOUCHER_REPLACEMENT_ENTITY_TYPE = "voucher_issuance";
export const VOUCHER_REPLACEMENT_EXPIRY_HOURS = 24;
/** A rep is blocked waiting, so an unactioned request nudges approvers after an hour. */
export const VOUCHER_REPLACEMENT_LATE_AFTER_MS = 60 * 60 * 1000;

export interface ApprovalRow {
  approval_type: string;
  entity_id: string;
  requested_by: string;
  status: string;
  expires_at: string | null;
  consumed_at: string | null;
}

export type ApprovalCheck = { ok: true } | { ok: false; error: string };

/** Whether `userId` may use this approval to replace `issuanceId` right now. */
export function checkReplacementApproval(
  row: ApprovalRow | null,
  ctx: { userId: string; issuanceId: string; now?: Date },
): ApprovalCheck {
  if (!row || row.approval_type !== VOUCHER_REPLACEMENT_APPROVAL_TYPE || row.entity_id !== ctx.issuanceId) {
    return { ok: false, error: "Approval not found for this voucher" };
  }
  if (row.requested_by !== ctx.userId) {
    return { ok: false, error: "This approval was granted to a different user" };
  }
  if (row.status === "rejected") return { ok: false, error: "This replacement request was rejected" };
  if (row.status === "pending") return { ok: false, error: "This replacement has not been approved yet" };
  if (row.status === "expired") return { ok: false, error: "This request expired. Please raise it again." };
  if (row.status !== "approved") return { ok: false, error: "This replacement is not approved" };
  if (row.consumed_at) return { ok: false, error: "This approval has already been used" };
  return { ok: true };
}

export function voucherReplacementExpiry(now: Date = new Date()): string {
  return new Date(now.getTime() + VOUCHER_REPLACEMENT_EXPIRY_HOURS * 60 * 60 * 1000).toISOString();
}
