/**
 * Pure rules for moving a security deposit between two customers. No I/O so
 * they can be unit-tested and shared with the dialog's preview.
 */
import { depositShortfall } from "@/lib/deposit-requirement";

export const DEPOSIT_TRANSFER_STATUSES = ["pending_approval", "approved", "rejected"] as const;
export type DepositTransferStatus = (typeof DEPOSIT_TRANSFER_STATUSES)[number];

export const DEPOSIT_TRANSFER_STATUS_LABELS: Record<DepositTransferStatus, string> = {
  pending_approval: "Awaiting admin approval",
  approved: "Approved",
  rejected: "Rejected",
};

export const DEPOSIT_TRANSFER_STATUS_COLORS: Record<DepositTransferStatus, string> = {
  pending_approval: "bg-amber-50 text-amber-800 border-amber-200",
  approved: "bg-emerald-50 text-emerald-800 border-emerald-200",
  rejected: "bg-slate-100 text-slate-600 border-slate-200",
};

export const DEPOSIT_TRANSFER_REQUEST_ROLES = ["admin", "manager", "accounts"] as const;

/** An admin approves, and never their own request. */
export function canApproveTransfer(role: string | null | undefined, userId: string, requestedBy: string): boolean {
  return role === "admin" && userId !== requestedBy;
}

/** Admins can reject any request; the requester can withdraw their own. */
export function canRejectTransfer(role: string | null | undefined, userId: string, requestedBy: string): boolean {
  return role === "admin" || userId === requestedBy;
}

export interface PoolPosition {
  required: number;
  available: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Both customers' position if `amount` moves. Leaving either short is allowed but shown. */
export function previewTransfer(from: PoolPosition, to: PoolPosition, amount: number) {
  const fromAvailable = r2(from.available - amount);
  const toAvailable = r2(to.available + amount);
  return {
    from: { available: fromAvailable, shortfall: depositShortfall(from.required, fromAvailable) },
    to: { available: toAvailable, shortfall: depositShortfall(to.required, toAvailable) },
  };
}
