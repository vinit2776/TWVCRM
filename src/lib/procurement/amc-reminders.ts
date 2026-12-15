import { amcReportState, type ReportStateBill, type ReportStatePo } from "@/lib/procurement/amc-report-state";

/**
 * Daily reminders for AMC work that is waiting. Pure, so the cron and its tests agree.
 *
 * Staff only. Each rung is sent once per cycle: the cron skips it when a notification with the
 * same title already exists for the contract and is newer than `since` (when the rung began).
 */

export const AMC_REMINDER_MAX_AGE_DAYS = 30;
/** A report is "due soon" this many days before its cycle ends. */
export const DUE_SOON_DAYS = 7;
/** Overdue gets a second, firmer reminder at this many days. */
export const OVERDUE_AGAIN_DAYS = 14;
/** An invoice is chased once its report has been in this many days with none uploaded. */
export const INVOICE_AFTER_DAYS = 3;
/** A vendor's upload is chased once it has waited this many days. */
export const VENDOR_UPLOAD_AFTER_DAYS = 1;

const DAY = 86_400_000;

export interface ReminderPo extends ReportStatePo {
  id: string;
  po_number: string;
}

export interface ReminderReport {
  id: string;
  created_at: string;
}

export interface ReminderUpload {
  id: string;
  created_at: string;
  asset_label: string;
}

export interface PlannedReminder {
  /** Notification dedupe: same entity and title since the rung began means already sent. */
  entityType: "purchase_order" | "amc_vendor_upload";
  entityId: string;
  title: string;
  body: string;
  url: string;
  /** ISO time the rung began; a notification older than this belongs to an earlier cycle. */
  since: string;
}

const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * DAY).toISOString();

export function planReminders(
  pos: Array<{ po: ReminderPo; reports: ReminderReport[]; bills: ReportStateBill[] }>,
  uploads: ReminderUpload[],
  today: string,
  now: Date
): PlannedReminder[] {
  const out: PlannedReminder[] = [];

  for (const { po, reports, bills } of pos) {
    const state = amcReportState(po, reports, bills, today);
    if (!state) continue;
    const url = `/procurement/orders/${po.id}`;

    const next = state.next;
    if (next?.started && next.to) {
      if (next.overdueDays >= OVERDUE_AGAIN_DAYS) {
        out.push({
          entityType: "purchase_order", entityId: po.id, url,
          title: "AMC report still overdue",
          body: `${po.po_number}: the report for cycle ${next.cycle} is ${next.overdueDays} days overdue.`,
          since: addDays(next.to, OVERDUE_AGAIN_DAYS),
        });
      } else if (next.overdueDays >= 1) {
        out.push({
          entityType: "purchase_order", entityId: po.id, url,
          title: "AMC report overdue",
          body: `${po.po_number}: the report for cycle ${next.cycle} is ${next.overdueDays} day${next.overdueDays > 1 ? "s" : ""} overdue.`,
          since: addDays(next.to, 1),
        });
      } else {
        const left = Math.round((Date.parse(next.to) - Date.parse(today)) / DAY);
        if (left <= DUE_SOON_DAYS) {
          out.push({
            entityType: "purchase_order", entityId: po.id, url,
            title: "AMC report due soon",
            body: `${po.po_number}: the report for cycle ${next.cycle} is due ${left === 0 ? "today" : `in ${left} day${left > 1 ? "s" : ""}`}.`,
            since: addDays(next.to, -DUE_SOON_DAYS),
          });
        }
      }
    }

    // The newest report with no live invoice tied to it has been waiting since it was filed.
    if (state.invoiceDue) {
      const invoiced = new Set(bills.filter((b) => b.approval_status !== "withdrawn" && b.service_report_id).map((b) => b.service_report_id));
      const waiting = reports.filter((r) => !invoiced.has(r.id)).sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
      if (waiting && now.getTime() - Date.parse(waiting.created_at) >= INVOICE_AFTER_DAYS * DAY) {
        out.push({
          entityType: "purchase_order", entityId: po.id, url,
          title: "AMC invoice to upload",
          body: `${po.po_number}: the service report is in. The vendor's invoice has not been uploaded.`,
          since: addDays(waiting.created_at.slice(0, 10), INVOICE_AFTER_DAYS),
        });
      }
    }
  }

  for (const u of uploads) {
    if (now.getTime() - Date.parse(u.created_at) >= VENDOR_UPLOAD_AFTER_DAYS * DAY) {
      out.push({
        entityType: "amc_vendor_upload", entityId: u.id, url: "/procurement/amc",
        title: "Vendor upload to check",
        body: `${u.asset_label}: a vendor uploaded a file through the QR code. Accept it as the report, or reject it.`,
        since: addDays(u.created_at.slice(0, 10), VENDOR_UPLOAD_AFTER_DAYS),
      });
    }
  }

  return out;
}
