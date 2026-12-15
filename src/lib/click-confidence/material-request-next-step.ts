/**
 * What is left on a material request, followed through to the vendor being paid:
 * Submitted → Approved → PO made → Ordered → Delivered → Invoice in → Bill approved → Paid.
 *
 * Who acts (from the request, order and bill routes):
 *   - Submit: the requester (or a procurement role).
 *   - Approve / Reject: admin or manager; admin only above the approval limit.
 *   - Create PO, Mark as Ordered, Record Delivery, upload the vendor invoice:
 *     admin, manager or office admin ("Procurement").
 *   - Approve the bill: admin. Pay it: Accounts.
 *
 * Late rules (owner decision, per flow):
 *   - Approval: late 2 days after it was submitted.
 *   - PO made and marked ordered: late 3 days after approval.
 *   - Delivery: late 7 days after the order was placed.
 *   - Vendor invoice: late 7 days after delivery.
 *   - Bill approval and payment follow the vendor bill's own rules (3 days, 7 days).
 *
 * A request with several POs follows the one furthest behind, so the bar always
 * names the step that holds the request up.
 */
import { formatCurrency } from "@/lib/utils";
import {
  ACTOR_LABELS, buildSteps, dayWord, daysSince,
  type Actor, type NextStep, type NextStepAction,
} from "@/lib/click-confidence/next-step";

export interface MrBillFacts {
  id: string;
  billNumber: string;
  approvalStatus: string;
  paymentStatus: string;
  totalAmount?: number | null;
  createdAt?: string | null;
  approvedAt?: string | null;
}

export interface MrPoFacts {
  id: string;
  poNumber: string;
  /** pending / ordered / partially_received / received / invoice_received / invoice_approved / cancelled / partially_cancelled */
  status: string;
  isService: boolean;
  createdAt?: string | null;
  orderedAt?: string | null;
  /** Latest received delivery, or latest service report. */
  deliveredAt?: string | null;
  delivered: boolean;
  bills: MrBillFacts[];
}

export interface MaterialRequestFacts {
  /** draft / submitted / approved / rejected / partially_ordered / po_created / cancelled */
  status: string;
  amount: number;
  approvalLimit: number;
  createdAt?: string | null;
  submittedAt?: string | null;
  approvedAt?: string | null;
  rejectionReason?: string | null;
  /** Already paid before it was raised; nothing to order. */
  spendPaidOn?: string | null;
  /** A facility task spend approved without a PO: paid and tracked on the task. */
  facilityIssueId?: string | null;
  spendPoRequired?: boolean | null;
  /** POs from the lifecycle API. Null when this user can't load them. */
  pos: MrPoFacts[] | null;
}

const APPROVE_LATE_DAYS = 2;
const PO_LATE_DAYS = 3;
const DELIVERY_LATE_DAYS = 7;
const INVOICE_LATE_DAYS = 7;
const BILL_APPROVE_LATE_DAYS = 3;
const BILL_PAY_LATE_DAYS = 7;

const LABELS = ["Submitted", "Approved", "PO\nmade", "Ordered", "Delivered", "Invoice\nin", "Bill\napproved", "Paid"];

const FINISH = "The vendor is paid for it, through the PO and the bill.";

/** How far one PO has got, 0..5 over the last six steps (PO made = 0 … Paid = 5). */
function poProgress(po: MrPoFacts): number {
  const live = po.bills.filter((b) => b.approvalStatus !== "rejected" && b.approvalStatus !== "withdrawn");
  // Several bills on one PO: the slowest bill decides, so a paid bill can't hide one still waiting.
  if (live.length > 0) {
    if (live.some((b) => b.approvalStatus !== "approved")) return 3;
    if (live.some((b) => b.paymentStatus !== "paid")) return 4;
    return 5;
  }
  if (po.delivered) return 2;
  if (po.status !== "pending") return 1;
  return 0;
}

export function materialRequestNextStep(f: MaterialRequestFacts, now: Date = new Date()): NextStep | null {
  const s = f.status;
  const submitted = s !== "draft";
  const approved = ["approved", "partially_ordered", "po_created"].includes(s);
  const flowLabel = "Material request";

  const make = (doneUpTo: number): { steps: ReturnType<typeof buildSteps>; stepsLeft: number } => {
    const steps = buildSteps(LABELS, LABELS.map((_, i) => i < doneUpTo));
    return { steps, stepsLeft: steps.filter((x) => x.status !== "done").length };
  };
  const line = (text: string, kind: "finished" | "stopped" | "info", doneUpTo: number, action?: NextStepAction): NextStep => {
    const { steps } = make(doneUpTo);
    return {
      flowLabel, steps, finished: kind === "finished", stopped: kind === "stopped", info: kind === "info",
      actor: "nobody", waitingOn: text, youCan: "", action, finishes: "", stepsLeft: kind === "finished" ? 0 : LABELS.length - doneUpTo,
      since: null, late: false, ageText: null,
    };
  };
  const open = (
    doneUpTo: number, actor: Actor, waitingOn: string, youCan: string,
    since: string | null | undefined, lateAfterDays: number | null, action?: NextStepAction,
  ): NextStep => {
    const { steps, stepsLeft } = make(doneUpTo);
    const days = daysSince(since, now);
    return {
      flowLabel, steps, finished: false, actor, waitingOn, youCan, action, finishes: FINISH, stepsLeft,
      since: since ?? null,
      late: lateAfterDays !== null && days !== null && days > lateAfterDays,
      ageText: days === null ? null : `Waiting ${dayWord(days)} on ${ACTOR_LABELS[actor]}`,
    };
  };

  if (s === "rejected") {
    return line(`Stopped: rejected${f.rejectionReason ? ` (${f.rejectionReason})` : ""}. The requester can edit the prices and resubmit it.`, "stopped", 1);
  }
  if (s === "cancelled") return line("Stopped: this request was cancelled. Nothing more happens on it.", "stopped", submitted ? 1 : 0);

  if (f.spendPaidOn && approved) {
    return line(`Nothing left. It was already paid on ${shortDate(f.spendPaidOn)} and confirmed on the task; there was nothing to order.`, "finished", LABELS.length);
  }

  if (!submitted) {
    return open(0, "requester", "The requester to finish it and press Submit for Approval.",
      "Press Submit for Approval.", f.createdAt, null);
  }

  const amount = formatCurrency(f.amount);
  if (s === "submitted") {
    const adminOnly = f.amount > f.approvalLimit;
    return adminOnly
      ? open(1, "admin", `An admin to approve or reject ${amount}. Above ${formatCurrency(f.approvalLimit)}, only an admin can approve.`,
          "Approve or Reject on this page.", f.submittedAt ?? f.createdAt, APPROVE_LATE_DAYS)
      : open(1, "approver", `An admin or manager to approve or reject ${amount}.`,
          "Approve or Reject on this page.", f.submittedAt ?? f.createdAt, APPROVE_LATE_DAYS);
  }

  if (f.facilityIssueId && f.spendPoRequired === false) {
    return line("Approved without a purchase order. The bill or petty-cash payment is recorded on the facility task, so follow it there.", "info", 2,
      { label: "Open the task", href: `/facility/issues/${f.facilityIssueId}` });
  }

  const live = (f.pos ?? []).filter((p) => p.status !== "cancelled");
  // Without the PO list (this role can't load it) we can only speak for the steps up to approval.
  if (f.pos === null && s !== "approved") return null;

  if (live.length === 0) {
    return open(2, "procurement", "An admin, manager or office admin to create the purchase order.",
      "Press Create PO.", f.approvedAt, PO_LATE_DAYS);
  }

  const someUnordered = s === "partially_ordered";
  const behind = [...live].sort((a, b) => poProgress(a) - poProgress(b))[0];
  const p = poProgress(behind);
  const poLink: NextStepAction = { label: `Open ${behind.poNumber}`, href: `/procurement/orders/${behind.id}` };
  const restNote = someUnordered ? " Some items still need a PO too." : "";
  const many = live.length > 1 ? ` (${live.length} POs; this one is furthest behind)` : "";

  if (p === 5 && !someUnordered) {
    const paid = live.flatMap((po) => po.bills.filter((b) => b.paymentStatus === "paid").map((b) => b.billNumber));
    return line(`Nothing left. ${live.length > 1 ? `All ${live.length} orders were` : "It was"} delivered and the vendor was paid (${paid.join(", ")}).`, "finished", LABELS.length);
  }
  if (p === 5 && someUnordered) {
    return open(2, "procurement", "An admin, manager or office admin to create a PO for the items not ordered yet.",
      "Press Create PO.", f.approvedAt, PO_LATE_DAYS);
  }

  switch (p) {
    case 0:
      return open(3, "procurement", `${behind.poNumber} to be placed with the vendor and marked as ordered${many}.${restNote}`,
        "Place the order, then press Mark as Ordered on the PO.", f.approvedAt, PO_LATE_DAYS, poLink);
    case 1:
      return open(4, "vendor", behind.isService
          ? `The vendor to do the work on ${behind.poNumber}${many}. Procurement logs the visit when it's done.${restNote}`
          : `The vendor to deliver ${behind.poNumber}${many}. Procurement records it when it arrives.${restNote}`,
        behind.isService ? "Chase the vendor. Log the visit on the PO once it's done." : "Chase the vendor. Record Delivery on the PO when it arrives.",
        behind.orderedAt ?? behind.createdAt, DELIVERY_LATE_DAYS, poLink);
    case 2:
      return open(5, "vendor", `The vendor's invoice for ${behind.poNumber}${many}. Procurement uploads it on the PO.${restNote}`,
        "Ask the vendor for the invoice, then press Vendor Invoice on the PO.", behind.deliveredAt, INVOICE_LATE_DAYS, poLink);
    case 3: {
      const bill = behind.bills.find((b) => !["approved", "rejected", "withdrawn"].includes(b.approvalStatus)) ?? behind.bills[0];
      return open(6, "admin", `An admin to approve bill ${bill.billNumber}${bill.totalAmount ? ` (${formatCurrency(Number(bill.totalAmount))})` : ""}${many}.${restNote}`,
        "Approve it on the bill page.", bill.createdAt ?? behind.deliveredAt, BILL_APPROVE_LATE_DAYS,
        { label: `Open ${bill.billNumber}`, href: `/procurement/bills/${bill.id}` });
    }
    default: {
      const bill = behind.bills.find((b) => b.approvalStatus === "approved" && b.paymentStatus !== "paid") ?? behind.bills[0];
      return open(7, "accounts", `Accounts to pay bill ${bill.billNumber}${bill.totalAmount ? ` (${formatCurrency(Number(bill.totalAmount))})` : ""}${many}.${restNote}`,
        "Record Payment in Acc Payables.", bill.approvedAt, BILL_PAY_LATE_DAYS,
        { label: `Open ${bill.billNumber}`, href: `/procurement/bills/${bill.id}` });
    }
  }
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
}
