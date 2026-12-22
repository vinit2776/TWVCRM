import { serviceBillingStep } from "@/lib/procurement/amc-billing";
import { cycleSpan, type ServiceReportPo } from "@/lib/procurement/service-report-period";

export interface ReportStatePo extends ServiceReportPo {
  po_type?: string | null;
  status: string;
  amc_terminated_at?: string | null;
  cycle_count?: number | null;
  opening_cycles?: number | null;
  amc_visits_covered?: number | null;
}

export interface ReportStateBill {
  service_report_id?: string | null;
  approval_status?: string | null;
  payment_status?: string | null;
}

export interface AmcReportState {
  /** The next cycle still without a service report; null when every cycle has one. */
  next: {
    cycle: number;
    total: number;
    from: string | null;
    to: string | null;
    /** False while the cycle's first day is still ahead. */
    started: boolean;
    overdueDays: number;
  } | null;
  /** A report is filed and its invoice is not. */
  invoiceDue: boolean;
  /** The most urgent thing happening to an invoice already filed. */
  bill: "rejected" | "approval" | "payment" | null;
}

const DAY = 86_400_000;

/**
 * Where a contract stands on reports and invoices, for the AMC list. Null when nothing can be
 * filed: not a service order, not yet ordered, closed or terminated.
 */
export function amcReportState(
  po: ReportStatePo,
  reports: Array<{ id: string }>,
  bills: ReportStateBill[],
  today: string
): AmcReportState | null {
  if (po.po_type !== "service" || po.status !== "ordered" || po.amc_terminated_at) return null;

  // Matches the order page: a withdrawn invoice is out of play, and only invoices tied to a report count.
  const ids = new Set(reports.map((r) => r.id));
  const tied = bills.filter(
    (b) => b.approval_status !== "withdrawn" && !!b.service_report_id && ids.has(b.service_report_id)
  );

  const opening = Math.max(0, po.opening_cycles ?? 0);
  const total = po.cycle_count ? po.cycle_count + opening : 0;
  const cycle = opening + reports.length + 1;

  let next: AmcReportState["next"] = null;
  if (!total || cycle <= total) {
    const span = cycleSpan(po, cycle);
    const late = span ? Math.round((Date.parse(today) - Date.parse(span.to)) / DAY) : 0;
    next = {
      cycle,
      total,
      from: span?.from ?? null,
      to: span?.to ?? null,
      started: !span || span.from <= today,
      overdueDays: Math.max(0, late),
    };
  }

  const bill = tied.some((b) => b.approval_status === "rejected")
    ? "rejected"
    : tied.some((b) => b.approval_status === "pending")
      ? "approval"
      : tied.some((b) => b.approval_status === "approved" && b.payment_status !== "paid")
        ? "payment"
        : null;

  return {
    next,
    invoiceDue: serviceBillingStep(reports.length, tied.length, po.cycle_count).nextAction === "upload_invoice",
    bill,
  };
}
