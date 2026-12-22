/** Whether a saved service report may still be changed, judged by the invoice tied to its cycle. */
export type ReportEditState = "open" | "invoice_pending" | "locked";

export function reportEditState(bill: { approval_status: string } | null | undefined): ReportEditState {
  if (!bill) return "open";
  // Rejected and withdrawn invoices are out of play, so the cycle reads as un-invoiced.
  if (bill.approval_status === "rejected" || bill.approval_status === "withdrawn") return "open";
  if (bill.approval_status === "approved") return "locked";
  return "invoice_pending";
}
