// The petty cash box: how much cash Accounts holds, and requests for more.
// Accounts ask, an admin approves, Accounts pay it from Acc Payables.

export const PC_BOX_METHODS = ["cash_withdrawal", "cheque", "cash"] as const;
export type PcBoxMethod = (typeof PC_BOX_METHODS)[number];
export const PC_BOX_METHOD_LABELS: Record<PcBoxMethod, string> = {
  cash_withdrawal: "Cash withdrawal", cheque: "Cheque", cash: "Cash received",
};
export type PcBoxStatus = "waiting" | "approved" | "paid" | "rejected" | "cancelled";
export const PC_BOX_STATUS_LABELS: Record<PcBoxStatus, string> = {
  waiting: "Waiting for admin", approved: "Approved, in Acc Payables", paid: "Paid",
  rejected: "Rejected", cancelled: "Cancelled",
};
export const PC_BOX_STATUS_COLORS: Record<PcBoxStatus, string> = {
  waiting: "bg-amber-50 border-l-amber-500", approved: "bg-blue-50 border-l-blue-500",
  paid: "bg-green-50 border-l-green-600", rejected: "bg-red-50 border-l-red-500", cancelled: "bg-muted border-l-muted-foreground",
};

export interface PcBoxRequest {
  id: string;
  request_number: string;
  amount: number;
  reason: string;
  status: PcBoxStatus;
  created_at: string;
  requested_by_name: string | null;
  decided_by_name: string | null;
  decision_note: string | null;
  paid_at: string | null;
  method: PcBoxMethod | null;
  reference: string | null;
}

export interface PcBoxEntry {
  seq: number;
  amount: number;
  balance_after: number;
  description: string;
  created_at: string;
}

export interface PcBoxCount {
  id: string;
  counted: number;
  expected: number;
  reason: string | null;
  status: "matched" | "waiting" | "approved" | "rejected";
  created_at: string;
  decision_note: string | null;
  counted_by: string;
  counted_by_name: string | null;
}

export interface PcBoxResponse {
  lastCount: PcBoxCount | null;
  enabled: boolean;
  viewer: { id: string; role: string };
  balance: number;
  requests: PcBoxRequest[];
  entries: PcBoxEntry[];
}

/** Only Accounts ask for more cash. */
export const canRequestCash = (role: string) => role === "accounts";
/** Only an admin decides. */
export const canDecideCash = (role: string) => role === "admin";
export const isBoxRequestOpen = (s: PcBoxStatus) => s === "waiting" || s === "approved";

/** How much a cash payment is beyond what the box holds; 0 when the box covers it. */
export function boxShortfall(balance: number, amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.max(0, Math.round((amount - balance) * 100) / 100);
}
