import { formatCurrency, formatDate } from "@/lib/utils";

/** Who clears a pre-approved bill. Bills are not assigned to individuals. */
export const PRE_APPROVED_PAYER = "Accounts team (Finance > Acc Payables)";

/** When the payment falls due for the batch a recurring setup uses. */
export function batchWhenText(batchType: string | null | undefined): string {
  if (batchType === "immediate") return "Immediately";
  if (batchType === "15th" || batchType === "25th") return `In the ${batchType} of the month batch`;
  return "In the payment batch set on approval";
}

export interface TrackedBill {
  created_at?: string | null;
  approved_at?: string | null;
  creator?: { full_name: string } | null;
  payment_status: string;
  payment_batch_date?: string | null;
  payment_date?: string | null;
  payment_reference?: string | null;
  amount_paid?: number | null;
  payment_hold_status?: string | null;
}

export interface PaymentStep {
  label: string;
  detail: string;
  state: "done" | "current" | "upcoming";
}

/** Where a pre-approved bill is on its way to being paid. */
export function paymentSteps(bill: TrackedBill): PaymentStep[] {
  const paid = bill.payment_status === "paid";
  const onHold = bill.payment_hold_status === "on_hold";
  const due = bill.payment_batch_date ? `Due ${formatDate(bill.payment_batch_date)}` : "No payment date set";
  const partPaid = bill.payment_status === "partially_paid" ? ` · ${formatCurrency(Number(bill.amount_paid ?? 0))} paid so far` : "";
  return [
    {
      label: "Entered",
      detail: [bill.creator?.full_name, bill.created_at ? formatDate(bill.created_at) : null].filter(Boolean).join(" · "),
      state: "done",
    },
    { label: "Pre-approved", detail: "No manual approval needed", state: "done" },
    {
      label: onHold ? "On hold by Accounts" : "With Accounts",
      detail: paid ? "Cleared" : `${due}${partPaid}`,
      state: paid ? "done" : "current",
    },
    {
      label: "Paid",
      detail: paid
        ? [bill.payment_date ? formatDate(bill.payment_date) : null, bill.payment_reference].filter(Boolean).join(" · ")
        : "Not yet",
      state: paid ? "done" : "upcoming",
    },
  ];
}

/** Marks a pre-approved bill's table row while it still waits to be paid. */
export function preApprovedRowClass(bill: {
  auto_approved?: boolean | null;
  approval_status?: string | null;
  payment_status?: string | null;
}): string {
  const waiting = !!bill.auto_approved
    && (!bill.approval_status || bill.approval_status === "approved")
    && bill.payment_status !== "paid";
  return waiting ? "bg-violet-50 [&>td:first-child]:shadow-[inset_4px_0_0_0_#8b5cf6]" : "";
}
