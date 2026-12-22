import { isDeadBillStatus } from "@/lib/constants";

/** Where the vendor's separate bill for an uncovered breakdown has got to. */
export type RepairStage = "needed" | "approval" | "payment" | "paid";

export interface RepairBillLike {
  approval_status?: string | null;
  payment_status?: string | null;
}

/** A rejected or withdrawn bill does not count: the repair still needs a bill. */
export function repairStage(bills: RepairBillLike[] | null | undefined): RepairStage {
  const live = (bills ?? []).filter((b) => !isDeadBillStatus(b.approval_status));
  if (live.length === 0) return "needed";
  if (live.some((b) => b.payment_status === "paid")) return "paid";
  if (live.some((b) => b.approval_status === "approved")) return "payment";
  return "approval";
}

export const REPAIR_STAGE_LABEL: Record<RepairStage, string> = {
  needed: "Not covered: repair bill needed",
  approval: "Repair bill awaiting approval",
  payment: "Repair bill with Accounts",
  paid: "Repair bill paid",
};

/** Who may raise the repair bill: the people who may create any vendor bill. */
export function canRaiseRepairBill(role: string | null | undefined): boolean {
  return role === "admin" || role === "manager" || role === "office_admin";
}

export interface RepairBillRef {
  id: string;
  bill_number: string;
  approval_status: string | null;
  payment_status: string | null;
}

/** The bill to point at: the furthest-along live one, else null. */
export function currentRepairBill<T extends RepairBillRef>(bills: T[] | null | undefined): T | null {
  const live = (bills ?? []).filter((b) => !isDeadBillStatus(b.approval_status));
  return live.find((b) => b.payment_status === "paid") ?? live.find((b) => b.approval_status === "approved") ?? live[0] ?? null;
}
