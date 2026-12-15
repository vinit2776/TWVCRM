import { breakdownCounts } from "@/lib/procurement/amc-breakdown";
import { repairStage } from "@/lib/procurement/amc-repair-bill";
import type { AmcReportState } from "@/lib/procurement/amc-report-state";
import { canDecideCover } from "@/lib/procurement/amc-access";

/**
 * What a contract needs from the person looking at the list. One group per contract, most urgent
 * first, so the To do tab reads top to bottom.
 */
export type TodoGroup = "overdue" | "breakdown" | "invoice" | "due" | "waiting";

export const TODO_ORDER: TodoGroup[] = ["overdue", "breakdown", "invoice", "due", "waiting"];

export const TODO_LABEL: Record<TodoGroup, string> = {
  overdue: "Overdue",
  breakdown: "Breakdowns",
  invoice: "Invoice to upload",
  due: "Reports due",
  waiting: "Waiting on others",
};

export interface TodoRow {
  report_state: AmcReportState | null;
  breakdowns?: Array<{ cover_status?: string | null; repair_bills?: Parameters<typeof repairStage>[0] }>;
}

/** Floor managers upload reports and report breakdowns; invoices are the office's work. */
const REPORT_ONLY_ROLES = ["floor_manager"];

export function todoGroup(row: TodoRow, role: string | null | undefined): TodoGroup | null {
  const s = row.report_state;
  if (!s) return null;
  const officeWork = !role || !REPORT_ONLY_ROLES.includes(role);

  if (s.next && s.next.overdueDays > 0) return "overdue";

  const all = row.breakdowns ?? [];
  const c = breakdownCounts(all.map((b) => ({ event_type: "breakdown", cover_status: b.cover_status as never })));
  const toBill = all.filter((b) => b.cover_status === "not_covered" && repairStage(b.repair_bills) === "needed").length;
  // A floor manager reports and attends breakdowns; deciding cover and billing repairs is the office's.
  if (c.open > 0 || (officeWork && ((c.check > 0 && canDecideCover(role)) || toBill > 0))) return "breakdown";

  if (officeWork && (s.invoiceDue || s.bill === "rejected")) return "invoice";
  if (s.next?.started) return "due";
  if (officeWork && (s.bill === "approval" || s.bill === "payment")) return "waiting";
  return null;
}
