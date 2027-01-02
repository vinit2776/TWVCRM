"use client";

/**
 * Accounts Receivable — collections workspace.
 *
 * Shows every finalized billing statement that isn't fully paid, aged by
 * due_date. The page is the day-to-day surface for the accounts team to:
 *   • see who owes what, ordered by how overdue they are
 *   • record an offline payment without leaving the page
 *   • resend the proforma (re-uses the existing send-proforma endpoint)
 *   • copy the customer contact (email / phone) for follow-up calls
 *
 * Data comes from /api/accounting/receivables in a single call; all filter
 * tabs are client-side so flipping between them is instant.
 *
 * Reminder send + escalation ladder land in PR B (cron). For now this page is
 * read-and-record only.
 */

import { useState, useEffect, useMemo, useCallback, Fragment } from "react";
import { DepositRequestHistory } from "@/components/proposals/deposit-request-history";
import { SendPreviewPanel } from "@/components/shared/send-preview-panel";
import type { SendPreview } from "@/lib/send-preview";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ReminderStatus } from "@/components/shared/reminder-status";
import { INVOICE_TYPE_COLORS, INVOICE_TYPE_LABELS, describeInvoiceType, resolveCaseInvoiceType, type InvoiceType } from "@/lib/invoice-type";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { CustomerPanel, type PanelCustomer } from "@/components/accounting/customer-panel";
import { CallStatusBadge, LastContactLine } from "@/components/accounting/call-status";
import { CALL_CHIPS, callStatus, type CallChip, type CallStatus, type CustomerCallState } from "@/lib/collection-calls";
import { todayIST } from "@/lib/accounts-queue";
import { bestContact, buildContacts, type CustomerContacts, type PartyContact } from "@/lib/receivable-contacts";
import { Loader2, Phone, Users, IndianRupee, ExternalLink, Send, FileDown, Search, Bell, History, Download, LayoutList, BarChart2, RotateCcw, AlertTriangle, BadgeIndianRupee, CheckCircle2, XCircle, Wallet, Ban } from "lucide-react";
import { toast } from "sonner";
import { toastSendResult } from "@/lib/toast-send-result";
import { formatCurrency, formatDate } from "@/lib/utils";
import {
  ACCOUNTING_HEAD_LABELS, ACCOUNTING_HEAD_COLORS, type AccountingHead,
  ADHOC_ATTRIBUTION_PURPOSE_LABELS, type AdhocAttributionPurpose,
} from "@/lib/constants";
import { BillingLifecycleStatus } from "@/components/billing/billing-lifecycle-status";
import { RecordPaymentDialog } from "@/components/billing/record-payment-dialog";
import { PaidTab } from "@/components/billing/paid-tab";
import { WrittenOffStatementsPanel } from "@/components/billing/written-off-statements-panel";
import { CancelledStatementsPanel } from "@/components/billing/cancelled-statements-panel";
import { CancelInvoiceDialog } from "@/components/billing/cancel-invoice-dialog";
import { canApproveInvoiceCancel, canCancelInvoice, classifyForCancel } from "@/lib/invoice-cancel";
import { PaymentDetailDialog, type PaymentDetail } from "@/components/billing/payment-detail-dialog";
import { StatementTimelineDialog } from "@/components/billing/statement-timeline-dialog";
import { QueryThreadPanel } from "@/components/queries/query-thread-panel";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { InboxQueryButton } from "@/components/queries/inbox-query-button";
import { ReportPaymentDialog } from "@/components/queries/report-payment-dialog";
import {
  RecordOtherPaymentDialog,
  OTHER_KIND_STYLE,
  type OtherReceivableRow,
} from "@/components/billing/record-other-payment-dialog";
import { STATEMENT_PAYMENT_MODE_LABELS } from "@/lib/constants";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { canRecordPayments } from "@/lib/constants";
import { canOverridePiToGst, hasLivePi } from "@/lib/pi-override";
import { ConvertToGstEarlyDialog } from "@/components/billing/convert-to-gst-early-dialog";

interface Lead {
  id: string;
  first_name?: string;
  last_name?: string;
  company?: string;
  email?: string;
  phone?: string;
  mobile?: string;
  billing_emails?: string[];
}

interface Contract {
  id: string;
  contract_number: string;
  title?: string;
  billing_mode?: InvoiceType | null;
  lead?: Lead;
}

interface ProposalRef {
  id: string;
  proposal_number: string;
  lead?: Lead;
}

interface InvoiceRef {
  id: string;
  invoice_number: string;
  lead?: Lead;
  primary_head?: string | null;
  internal_notes?: string | null;
  attribution_purpose?: AdhocAttributionPurpose | null;
  attributed_contract?: { id: string; contract_number: string } | null;
}

interface AggregatorRef {
  id: string;
  name: string;
  primary_email?: string | null;
  primary_phone?: string | null;
  gst_number?: string | null;
  billing_mode?: InvoiceType | null;
}

interface CaseRef {
  id: string;
  case_number: string;
  client_name: string;
  client_company_name?: string | null;
  client_email?: string | null;
  client_phone?: string | null;
  client_gst_number?: string | null;
  bill_to?: "aggregator" | "client" | null;
  case_source?: "aggregator" | "direct" | null;
  billing_mode?: InvoiceType | null;
  aggregator?: AggregatorRef | null;
}

/** Synthesizes a Lead-shaped object from a Virtual Office case or aggregator so
 *  customerName()/candidateRecipients() work unchanged for these new sources.
 *  Only shows the aggregator when the case is actually billed to them —
 *  bill_to varies case by case for prepaid aggregators. */
function leadFromCase(c: CaseRef): Lead {
  const billTo = c.bill_to === "aggregator" ? c.aggregator : null;
  // "" and null both mean "not set" for these fields — a nullish-only fallback
  // (??) let a blank client_company_name/email/phone from the DB win over a
  // populated client_name, silently discarding the customer's actual name.
  return {
    id: c.id,
    company: billTo?.name || c.client_company_name || c.client_name,
    email: billTo?.primary_email || c.client_email || undefined,
    phone: billTo?.primary_phone || c.client_phone || undefined,
  };
}

interface BookingRef {
  id: string;
  booking_number: string | null;
  guest_name?: string | null;
  guest_email?: string | null;
  guest_phone?: string | null;
  guest_company?: string | null;
  lead?: Lead | null;
}

/** A booking's PI is raised for its lead, or for a guest who has no lead. */
function leadFromBooking(b: BookingRef): Lead {
  if (b.lead) return b.lead;
  return {
    id: b.id,
    company: b.guest_company || b.guest_name || undefined,
    email: b.guest_email || undefined,
    phone: b.guest_phone || undefined,
  };
}

function leadFromAggregator(a: AggregatorRef): Lead {
  return { id: a.id, company: a.name, email: a.primary_email ?? undefined, phone: a.primary_phone ?? undefined };
}

interface BookingAggregatorRef {
  id: string;
  name: string;
  billing_email: string;
  contact_mobile: string;
}

/** Normalizes a row's owner (contract, proposal PI, ad-hoc lead invoice, VO
 *  case, or postpaid aggregator consolidated invoice) into one shape so the
 *  UI doesn't need a branch per site. */
interface Party {
  id: string;
  number: string;
  lead?: Lead;
  href: string;
  isProposal: boolean;
  kind: "contract" | "proposal" | "invoice" | "booking" | "case" | "aggregator" | "unknown";
}

function partyOf(row: { contract: Contract | null; proposal?: ProposalRef | null; invoice?: InvoiceRef | null; booking?: BookingRef | null; booking_aggregator?: BookingAggregatorRef | null; case?: CaseRef | null; aggregator?: AggregatorRef | null }): Party {
  if (row.contract) {
    return { id: row.contract.id, number: row.contract.contract_number, lead: row.contract.lead, href: `/contracts/${row.contract.id}`, isProposal: false, kind: "contract" };
  }
  if (row.proposal) {
    return { id: row.proposal.id, number: row.proposal.proposal_number, lead: row.proposal.lead, href: `/proposals/${row.proposal.id}`, isProposal: true, kind: "proposal" };
  }
  if (row.invoice) {
    return { id: row.invoice.id, number: row.invoice.invoice_number, lead: row.invoice.lead, href: `/leads/${row.invoice.lead?.id ?? ""}`, isProposal: false, kind: "invoice" };
  }
  if (row.booking && row.booking_aggregator) {
    // The aggregator owes it; the booking is just which event.
    const a = row.booking_aggregator;
    return { id: a.id, number: row.booking.booking_number ?? "Booking", lead: { id: a.id, company: a.name, email: a.billing_email, phone: a.contact_mobile }, href: `/bookings/${row.booking.id}`, isProposal: false, kind: "booking" };
  }
  if (row.booking) {
    return { id: row.booking.id, number: row.booking.booking_number ?? "Booking", lead: leadFromBooking(row.booking), href: `/bookings/${row.booking.id}`, isProposal: false, kind: "booking" };
  }
  if (row.case) {
    return { id: row.case.id, number: row.case.case_number, lead: leadFromCase(row.case), href: `/cases/${row.case.id}`, isProposal: false, kind: "case" };
  }
  if (row.aggregator) {
    return { id: row.aggregator.id, number: row.aggregator.name, lead: leadFromAggregator(row.aggregator), href: `/aggregators/${row.aggregator.id}`, isProposal: false, kind: "aggregator" };
  }
  return { id: "", number: "—", lead: undefined, href: "#", isProposal: false, kind: "unknown" };
}

interface ReceivableRow {
  id: string;
  statement_number: string;
  statement_type: "rent" | "usage" | "combined";
  period_start: string;
  period_end: string;
  due_date: string | null;
  total_amount: number;
  amount_paid: number;
  balance_due: number;
  payment_status: "unpaid" | "partially_paid";
  proforma_sent_at: string | null;
  proforma_viewed_at?: string | null;
  gst_invoice_viewed_at?: string | null;
  razorpay_payment_link_url: string | null;
  last_reminder_sent_at: string | null;
  reminder_count: number;
  days_overdue: number | null;
  /** Open query threads on this statement — drives the row's Query badge. */
  open_query_count?: number;
  /** Deposit adjustments already requested against this statement and
   *  awaiting admin/manager approval — see ContractDepositAdjustmentsSection. */
  pending_deposit_adjustments?: Array<{
    id: string;
    amount: number;
    requested_at: string;
    requested_by_name: string | null;
  }>;
  status: string;
  gst_invoice_number: string | null;
  pi_cancelled_at: string | null;
  accounted: boolean;
  cancellation_requested_at?: string | null;
  cancellation_reason?: string | null;
  cancellation_requested_by_user?: { full_name: string } | null;
  pi_cancel_requested_at?: string | null;
  pi_cancel_requested_by?: string | null;
  pi_cancel_reason?: string | null;
  pi_cancel_requested_by_user?: { full_name: string } | null;
  tally_invoice_number?: string | null;
  issuance_channel?: string | null;
  proposal_id?: string | null;
  case_id?: string | null;
  aggregator_id?: string | null;
  payments: PaymentDetail[];
  contract: Contract | null;
  proposal?: ProposalRef | null;
  invoice?: InvoiceRef | null;
  booking?: BookingRef | null;
  booking_aggregator?: BookingAggregatorRef | null;
  case?: CaseRef | null;
  aggregator?: AggregatorRef | null;
  /** Type stamped when the invoice was raised (00760); null on older invoices. */
  invoice_type?: InvoiceType | null;
}

/**
 * A payment someone was told about but accounts haven't found in the bank yet.
 *
 * Advisory only — deliberately kept out of amount_paid and balance_due, which
 * still read as if nothing arrived. A customer's screenshot must not move
 * receivables; only a verified payment does.
 */
interface PendingPaymentReport {
  id: string;
  amount: number;
  paid_on: string;
  payment_mode: string;
  payer_name: string | null;
  payer_differs: boolean;
  claimed_statement_id: string | null;
  status: "reported" | "verified" | "rejected";
  created_at?: string;
  resolution_note: string | null;
  reviewed_at: string | null;
  reviewed_by: { full_name: string } | null;
  created_by: { full_name: string };
  query: { id: string; entity_type: string; entity_id: string } | null;
}

interface Summary {
  total_outstanding: number;
  count: number;
  due_soon: number;
  overdue: number;
  overdue_30: number;
  oldest_days: number;
}

type FilterKey = "all" | "due_soon" | "overdue" | "overdue_30" | "partial" | "reported" | "paid" | "written_off" | "cancelled";
type ViewMode = "detail" | "ageing";

/** Which customer a row belongs to, so one person gets one call across all
 *  their contracts. An aggregator-billed VO case belongs to the aggregator. */
function customerKeyOf(row: ReceivableRow): string {
  if (row.case?.bill_to === "aggregator" && row.case.aggregator) return row.case.aggregator.id;
  const party = partyOf(row);
  return party.lead?.id ?? party.id;
}

/** The lead behind a row, when the customer is one and so can be edited. */
function leadIdOf(row: ReceivableRow): string | null {
  if (row.booking_aggregator) return null;
  return (row.contract?.lead ?? row.proposal?.lead ?? row.invoice?.lead ?? row.booking?.lead)?.id ?? null;
}

function contactsOf(row: ReceivableRow, saved: Record<string, CustomerContacts>): PartyContact[] {
  const leadId = leadIdOf(row);
  return buildContacts(partyOf(row).lead, !!leadId, leadId ? saved[leadId] : undefined);
}

/** The document the customer holds, or null while a GST invoice is pending. */
function pdfHrefOf(row: ReceivableRow): string | null {
  if (row.gst_invoice_number) return `/api/billing-statements/${row.id}/gst-invoice-pdf`;
  if (row.contract?.billing_mode === "gst_direct" && !hasLivePi(row)) return null;
  return `/api/billing-statements/${row.id}/proforma-pdf`;
}

function panelCustomer(all: ReceivableRow[], key: string, saved: Record<string, CustomerContacts>): PanelCustomer | null {
  const own = all.filter((r) => customerKeyOf(r) === key);
  if (own.length === 0) return null;
  const first = own[0];
  const party = partyOf(first);
  const leadId = leadIdOf(first);
  const aggregatorId = first.case?.bill_to === "aggregator" ? first.case.aggregator?.id : first.aggregator?.id;
  const statementBase = leadId ? `leads/${leadId}`
    : first.booking_aggregator ? `booking-aggregators/${first.booking_aggregator.id}`
    : aggregatorId ? `aggregators/${aggregatorId}`
    : first.case ? `cases/${first.case.id}`
    : null;
  return {
    key,
    name: customerName(party.lead),
    href: leadId ? `/leads/${leadId}` : aggregatorId ? `/aggregators/${aggregatorId}` : party.href,
    leadId,
    primaryEmail: party.lead?.email ?? "",
    billingEmails: party.lead?.billing_emails ?? [],
    contacts: contactsOf(first, saved),
    statementEndpoint: statementBase ? `/api/${statementBase}/statement-of-account` : null,
    invoices: own.map((r) => {
      const p = partyOf(r);
      return {
        id: r.id,
        number: r.gst_invoice_number || r.statement_number,
        reference: p.number,
        href: p.href,
        dueDate: r.due_date,
        daysOverdue: r.days_overdue,
        balance: r.balance_due,
        pdfHref: pdfHrefOf(r),
        chaseable: !r.cancellation_requested_at,
      };
    }),
  };
}

/** One row in the Ageing view — all of one customer's open statements. */
interface AgingRow {
  key: string;
  references: string[];
  customerName: string;
  call?: PartyContact;
  status: CallStatus;
  last: CustomerCallState["last"];
  reminderAt: string | null;
  avgKey: string;
  invoiceCount: number;
  notDue: number;     // days_overdue < 0
  d1_15: number;      // 0 – 15
  d16_30: number;     // 16 – 30
  d31_45: number;     // 31 – 45
  d45plus: number;    // > 45
  total: number;
}

const FILTERS: { key: FilterKey; label: string; hint: string }[] = [
  { key: "all",        label: "All open",       hint: "Every unpaid / partial statement" },
  { key: "due_soon",   label: "Due ≤ 7 days",   hint: "Due date within the next week" },
  { key: "overdue",    label: "Overdue",        hint: "Due date is in the past" },
  { key: "overdue_30", label: "Overdue 30+",    hint: "More than a month past due" },
  { key: "partial",    label: "Partially paid", hint: "Some money in, balance pending" },
  { key: "reported",   label: "Reported",       hint: "Payments reported by customers, not yet verified" },
  { key: "paid",       label: "Paid",           hint: "Finalized statements settled in full" },
  { key: "written_off", label: "Written Off",   hint: "Uncollectible statements — excluded from active AR chasing" },
  { key: "cancelled",  label: "Cancelled",     hint: "Invoices cancelled, with the reason" },
];

function customerName(lead?: Lead): string {
  if (!lead) return "—";
  if (lead.company) return lead.company;
  return `${lead.first_name || ""} ${lead.last_name || ""}`.trim() || "—";
}

/** The invoice type a receivable follows, and whose setting it comes from.
 *  Contract rows carry the contract's mode; VO case rows follow the aggregator
 *  for aggregator cases (resolveCaseInvoiceType); aggregator rows carry the
 *  aggregator's. Proposal / ad-hoc / booking rows have no choice, so no badge. */
function rowInvoiceType(row: { invoice_type?: InvoiceType | null; contract?: Contract | null; case?: CaseRef | null; aggregator?: AggregatorRef | null }): { type: InvoiceType; tip: string } | null {
  let current: { type: InvoiceType; from: string } | null = null;
  if (row.case) {
    const r = resolveCaseInvoiceType(row.case);
    current = { type: r.type, from: r.source === "aggregator" ? `Aggregator ${row.case.aggregator?.name ?? ""}`.trim() : "This case" };
  } else if (row.aggregator) {
    current = { type: row.aggregator.billing_mode === "proforma_first" ? "proforma_first" : "gst_direct", from: `Aggregator ${row.aggregator.name}` };
  } else if (row.contract?.billing_mode) {
    current = { type: row.contract.billing_mode, from: `Contract ${row.contract.contract_number}` };
  }
  return describeInvoiceType(row.invoice_type, current);
}

/** gst_direct contracts never have a proforma stage — the invoice route is
 *  the contract's billing_mode, not just whether a GST invoice number has
 *  been generated yet (which can lag behind for a brand-new statement).
 *  Virtual Office statements (case- or aggregator-owned) are always
 *  gst_direct — there is no proforma stage for VO, by design. */
function isGstRoute(row: Pick<ReceivableRow, "gst_invoice_number" | "contract" | "case" | "aggregator">): boolean {
  return row.contract?.billing_mode === "gst_direct" || !!row.case || !!row.aggregator || !!row.gst_invoice_number;
}

/** Primary contact email + lead billing_emails, deduped, primary first. */
function candidateRecipients(lead?: Lead): string[] {
  if (!lead) return [];
  return Array.from(new Set([lead.email, ...(lead.billing_emails || [])].filter(Boolean))) as string[];
}

function daysOverdueBadge(days: number | null) {
  if (days === null) return <Badge variant="outline" className="text-muted-foreground">No due date</Badge>;
  if (days < 0) return <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200">Due in {Math.abs(days)}d</Badge>;
  if (days === 0) return <Badge className="bg-amber-100 text-amber-800 border-amber-300">Due today</Badge>;
  if (days < 7)  return <Badge className="bg-amber-100 text-amber-800 border-amber-300">{days}d overdue</Badge>;
  if (days < 30) return <Badge className="bg-orange-100 text-orange-800 border-orange-300">{days}d overdue</Badge>;
  return <Badge className="bg-red-100 text-red-800 border-red-300">{days}d overdue</Badge>;
}

/** Ageing view heat-shading: darker fill = closer to the worst value in that
 *  bucket column on the page, so a customer's overdue concentration reads at
 *  a glance instead of requiring five numbers to be compared by eye. Scaled
 *  per column (not globally) since buckets differ wildly in typical size. */
const AGEING_HEAT_TIERS = {
  d1_15:   ["bg-yellow-50 text-yellow-800", "bg-yellow-100 text-yellow-900", "bg-yellow-200 text-yellow-900"],
  d16_30:  ["bg-orange-50 text-orange-800", "bg-orange-100 text-orange-900", "bg-orange-200 text-orange-900"],
  d31_45:  ["bg-red-50 text-red-800", "bg-red-100 text-red-900", "bg-red-200 text-red-900"],
  d45plus: ["bg-red-100 text-red-900", "bg-red-200 text-red-900", "bg-red-300 text-red-900"],
} as const;

function ageingHeatCell(value: number, max: number, bucket: keyof typeof AGEING_HEAT_TIERS) {
  if (value <= 0) return <span className="text-gray-300">—</span>;
  const ratio = max > 0 ? value / max : 0;
  const tier = ratio > 0.66 ? 2 : ratio > 0.33 ? 1 : 0;
  return (
    <span className={`inline-block rounded px-2 py-0.5 font-medium ${AGEING_HEAT_TIERS[bucket][tier]}`}>
      {formatCurrency(value)}
    </span>
  );
}

export default function AccountsReceivablePage() {
  const [rows, setRows] = useState<ReceivableRow[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  // Deposits, top-ups and ad-hoc PIs — tracked separately from statements
  // because they carry a different shape (no GST, no proforma lifecycle).
  const [otherRows, setOtherRows] = useState<OtherReceivableRow[]>([]);
  const [otherSummary, setOtherSummary] = useState<OtherSummary | null>(null);
  const [avgDays, setAvgDays] = useState<Record<string, number>>({});
  const [savedContacts, setSavedContacts] = useState<Record<string, CustomerContacts>>({});
  const [panelKey, setPanelKey] = useState<string | null>(null);
  const [canEmail, setCanEmail] = useState(false);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<ViewMode>("detail");
  const [canRecordPayment, setCanRecordPayment] = useState(false);
  const [canConvertPi, setCanConvertPi] = useState(false);
  const [convertRow, setConvertRow] = useState<ReceivableRow | null>(null);
  const [canCancel, setCanCancel] = useState(false);
  const [me, setMe] = useState<{ id: string | null; role: string | null }>({ id: null, role: null });
  const [cancelRow, setCancelRow] = useState<ReceivableRow | null>(null);
  // Which row has its query thread expanded (one at a time).
  const [queryRowId, setQueryRowId] = useState<string | null>(null);

  // Record-payment dialog state (form lives in RecordPaymentDialog)
  const [payRow, setPayRow] = useState<ReceivableRow | null>(null);
  // "Payment received" detail dialog — opened from a partially-paid row's Paid amount.
  const [paymentDetailRow, setPaymentDetailRow] = useState<ReceivableRow | null>(null);
  const [resending, setResending] = useState<string | null>(null);
  const [remindingId, setRemindingId] = useState<string | null>(null);

  // Resend dialog state
  const [resendRow, setResendRow] = useState<ReceivableRow | null>(null);
  const [resendCc, setResendCc] = useState("");
  const [resendSubmitting, setResendSubmitting] = useState(false);
  const [resendNewLink, setResendNewLink] = useState(false);
  // All addresses on file (primary contact email + lead billing_emails) default
  // checked; user can uncheck one-off for a specific send.
  const [resendRecipients, setResendRecipients] = useState<Set<string>>(new Set());
  // The proforma or GST invoice email as this resend will build it, from the
  // send route's own preview mode.
  const [resendPreview, setResendPreview] = useState<SendPreview | null>(null);
  const [resendPreviewError, setResendPreviewError] = useState<string | null>(null);
  const [resendPreviewLoading, setResendPreviewLoading] = useState(false);
  const resendPreviewKey = JSON.stringify([resendRow?.id, Array.from(resendRecipients), resendCc, resendNewLink]);
  useEffect(() => {
    if (!resendRow || resendRecipients.size === 0) return;
    // Same choice of route as submitResend.
    const route = resendRow.gst_invoice_number ? "resend-gst-invoice" : resendNewLink ? "reissue-payment-link" : "send-proforma";
    let cancelled = false;
    const timer = setTimeout(async () => {
      setResendPreviewLoading(true);
      try {
        const cc = resendCc.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
        const res = await fetch(
          `/api/billing-statements/${resendRow.id}/${route}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ preview: true, to: Array.from(resendRecipients), cc: cc.length ? cc : undefined }),
          },
        );
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        if (res.ok && json?.preview) { setResendPreview(json.preview); setResendPreviewError(null); }
        else setResendPreviewError(json?.previewUnavailable || json?.error || `HTTP ${res.status}`);
      } catch {
        if (!cancelled) setResendPreviewError("network error");
      } finally {
        if (!cancelled) setResendPreviewLoading(false);
      }
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
    // resendPreviewKey stands in for the row, recipients, CC and link choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resendPreviewKey]);

  // History drawer state — also opened from the Paid tab (PaidStatementsPanel),
  // so the shape is the minimal subset both callers can supply. Fetching and
  // rendering live in StatementTimelineDialog.
  const [historyRow, setHistoryRow] = useState<{ id: string; statement_number: string } | null>(null);

  // "The customer says they've paid" — reporting is open to every role, so
  // this dialog is not behind canRecordPayment.
  const [reportRow, setReportRow] = useState<ReceivableRow | null>(null);
  const [pendingReports, setPendingReports] = useState<PendingPaymentReport[]>([]);
  // Reporting a security deposit paid straight into the bank, or an ad-hoc
  // invoice reported paid before it was ever formally sent through the CRM.
  // Separate state from reportRow because these hang off different entity
  // types.
  const [reportDepositRow, setReportDepositRow] = useState<OtherReceivableRow | null>(null);
  // Set only for the ad-hoc-invoice case: reporting one requires a
  // billing_statement to attach the claim to, which a still-draft invoice
  // doesn't have yet — see openReportForOtherRow.
  const [reportAdhocStatementId, setReportAdhocStatementId] = useState<string | null>(null);
  const [promotingAdhocId, setPromotingAdhocId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/accounting/receivables");
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to load");
      setRows(json.rows || []);
      setSummary(json.summary || null);
      setOtherRows(json.other_rows || []);
      setOtherSummary(json.other_summary || null);
      setSavedContacts(json.contacts_by_lead || {});
      setCallStates(json.call_states || {});
      setCanLogCalls(!!json.call_log_available);
      setAvgDays(json.avgDays || {});

      // Non-fatal: an AR page without the advisory banner is still a working
      // AR page, so a failure here must not blank the receivables list.
      try {
        // "recent" = still pending, plus anything settled in the last
        // fortnight. A rejected report used to disappear the moment accounts
        // answered it, leaving the row looking untouched and the reporter
        // with no trace of what was found.
        const repRes = await fetch("/api/queries/payment-reports?status=recent", { cache: "no-store" });
        setPendingReports(repRes.ok ? ((await repRes.json()).items ?? []) : []);
      } catch {
        setPendingReports([]);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to load receivables");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const withdrawCancellation = useCallback(async (row: ReceivableRow) => {
    if (!window.confirm(`Withdraw the cancellation request for ${row.statement_number}? Reminders will resume.`)) return;
    try {
      const res = await fetch(`/api/billing-statements/${row.id}/withdraw-cancellation`, { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to withdraw");
      toast.success("Cancellation withdrawn. Reminders have resumed; reissue the payment link if the customer needs one.");
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to withdraw");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const decidePiCancel = useCallback(async (row: ReceivableRow, action: "approve" | "reject") => {
    let body: { reason?: string } = {};
    if (action === "approve") {
      if (!window.confirm(`Approve cancelling ${row.statement_number}? It will be marked cancelled and its payment link stopped.`)) return;
    } else if (row.pi_cancel_requested_by !== me.id) {
      const reason = window.prompt(`Why reject cancelling ${row.statement_number}? (at least 10 characters)`);
      if (reason === null) return;
      body = { reason };
    } else if (!window.confirm(`Withdraw your cancellation request for ${row.statement_number}?`)) return;
    try {
      const res = await fetch(`/api/billing-statements/${row.id}/${action}-cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed");
      toast.success(action === "approve" ? `${row.statement_number} cancelled.` : "Request closed. The invoice stays live.");
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.id]);

  useEffect(() => {
    fetch("/api/me")
      .then((res) => res.json())
      .then((me) => {
        setMe({ id: me.id ?? null, role: me.role ?? null });
        setCanRecordPayment(canRecordPayments(me.role));
        setCanEmail(["admin", "manager", "accounts"].includes(me.role));
        setCanConvertPi(canOverridePiToGst(me.role));
        setCanCancel(canCancelInvoice(me.role));
      })
      .catch(() => {
        setCanRecordPayment(false);
        setCanConvertPi(false);
        setCanCancel(false);
      });
  }, []);

  /**
   * Pending reports keyed by "<entity_type>:<entity_id>".
   *
   * A report raised against a contract belongs to every open statement on
   * that contract, because the reporter didn't know which invoice was paid —
   * that's the whole premise. So a row matches on its own id OR its
   * contract's, and a contract-scoped claim shows on each of that contract's
   * open rows rather than being invisible until someone opens Queries.
   */
  const reportsByEntity = useMemo(() => {
    const map = new Map<string, PendingPaymentReport[]>();
    for (const rep of pendingReports) {
      if (!rep.query) continue;
      const key = `${rep.query.entity_type}:${rep.query.entity_id}`;
      map.set(key, [...(map.get(key) ?? []), rep]);
    }
    return map;
  }, [pendingReports]);

  const reportsForRow = useCallback(
    (row: ReceivableRow): PendingPaymentReport[] => [
      ...(reportsByEntity.get(`billing_statement:${row.id}`) ?? []),
      // Contract-scoped reports belong to whichever invoice the reporter said
      // the customer paid. Before claimed_statement_id existed there was no
      // way to know, so the banner had to appear on every open row of the
      // contract — which meant one ₹5 claim against a customer with four open
      // invoices drew four identical banners. Now it lands on the named one,
      // and only falls back to all rows when the reporter genuinely didn't
      // know which invoice it was.
      ...(row.contract?.id
        ? (reportsByEntity.get(`contract:${row.contract.id}`) ?? []).filter(
            (rep) => !rep.claimed_statement_id || rep.claimed_statement_id === row.id,
          )
        : []),
    ],
    [reportsByEntity],
  );

  /**
   * Reports on the Other-receivables rows — security deposits, which hang off
   * the proposal rather than a statement or contract.
   *
   * These were being fetched and were simply never looked up: reportsForRow
   * only ever asked for billing_statement and contract keys, so reporting a
   * deposit paid produced no confirmation anywhere on this page. The report
   * saved correctly; there was just nothing rendering it.
   */
  const reportsForOtherRow = useCallback(
    (row: OtherReceivableRow): PendingPaymentReport[] => {
      if (row.kind !== "deposit") return [];
      const all = reportsByEntity.get(`proposal_deposit:${row.id}`) ?? [];
      // Reports hang off the proposal, so with several parts out each one would
      // appear under every part. Keep a part's own: the report for its amount.
      return row.part_id ? all.filter((r) => Math.abs(Number(r.amount) - row.total_amount) <= 1) : all;
    },
    [reportsByEntity],
  );

  const filtered = useMemo(() => {
    let r = rows;
    if (filter === "due_soon")   r = r.filter((x) => x.days_overdue !== null && x.days_overdue >= -7 && x.days_overdue < 0);
    if (filter === "overdue")    r = r.filter((x) => x.days_overdue !== null && x.days_overdue >= 0);
    if (filter === "overdue_30") r = r.filter((x) => x.days_overdue !== null && x.days_overdue >= 30);
    if (filter === "partial")    r = r.filter((x) => x.payment_status === "partially_paid");
    if (filter === "reported")   r = r.filter((x) => reportsForRow(x).length > 0);

    if (search.trim()) {
      const q = search.toLowerCase();
      r = r.filter((x) => {
        const party = partyOf(x);
        return (
          party.number?.toLowerCase().includes(q) ||
          x.statement_number?.toLowerCase().includes(q) ||
          customerName(party.lead).toLowerCase().includes(q)
        );
      });
    }
    return r;
  }, [rows, filter, search, reportsForRow]);

  /**
   * Deposits, top-ups and ad-hoc invoices, filtered the same way as the
   * statements table above — so the "Deposits & ad-hoc invoices" card stays
   * in sync with whichever filter tab / search is active instead of always
   * showing its full unfiltered contents regardless of context.
   */
  const filteredOtherRows = useMemo(() => {
    let r = otherRows;
    if (filter === "due_soon")   r = r.filter((x) => x.days_overdue !== null && x.days_overdue >= -7 && x.days_overdue < 0);
    if (filter === "overdue")    r = r.filter((x) => x.days_overdue !== null && x.days_overdue >= 0);
    if (filter === "overdue_30") r = r.filter((x) => x.days_overdue !== null && x.days_overdue >= 30);
    if (filter === "reported")   r = r.filter((x) => reportsForOtherRow(x).length > 0);
    // fetchOtherReceivables() already excludes draft/paid/cancelled rows, and
    // there's no partial-payment concept for these entity kinds yet — so
    // neither "Partially paid" nor "Paid" has anything to show here.
    if (filter === "partial" || filter === "paid") r = [];

    if (search.trim()) {
      const q = search.toLowerCase();
      r = r.filter((x) => x.reference.toLowerCase().includes(q) || x.party_name.toLowerCase().includes(q));
    }
    return r;
  }, [otherRows, filter, search, reportsForOtherRow]);

  /**
   * Needs-attention strip totals — always over the full unfiltered `rows` /
   * `otherRows` / `pendingReports`, not `filtered`, so clicking a card gives
   * an accurate jump-filter regardless of which filter/search is currently
   * active. Deposits, top-ups and ad-hoc invoices are folded into the same
   * overdue buckets as billing statements — they're real receivables too,
   * and leaving them out of these headline numbers is exactly what made
   * them invisible.
   */
  const kpis = useMemo(() => {
    const overdue30Rows = rows.filter((r) => r.days_overdue !== null && r.days_overdue >= 30);
    const overdueUnder30Rows = rows.filter((r) => r.days_overdue !== null && r.days_overdue >= 0 && r.days_overdue < 30);
    const dueSoonRows = rows.filter((r) => r.days_overdue !== null && r.days_overdue >= -7 && r.days_overdue < 0);
    const reportedClaims = pendingReports.filter((p) => p.status === "reported");

    const otherOverdue30 = otherRows.filter((r) => r.days_overdue !== null && r.days_overdue >= 30);
    const otherOverdueUnder30 = otherRows.filter((r) => r.days_overdue !== null && r.days_overdue >= 0 && r.days_overdue < 30);
    const otherDueSoon = otherRows.filter((r) => r.days_overdue !== null && r.days_overdue >= -7 && r.days_overdue < 0);

    return {
      overdue30Count: overdue30Rows.length + otherOverdue30.length,
      overdue30Sum: overdue30Rows.reduce((s, r) => s + r.balance_due, 0) + otherOverdue30.reduce((s, r) => s + r.balance_due, 0),
      overdueUnder30Count: overdueUnder30Rows.length + otherOverdueUnder30.length,
      overdueUnder30Sum: overdueUnder30Rows.reduce((s, r) => s + r.balance_due, 0) + otherOverdueUnder30.reduce((s, r) => s + r.balance_due, 0),
      dueSoonCount: dueSoonRows.length + otherDueSoon.length,
      dueSoonSum: dueSoonRows.reduce((s, r) => s + r.balance_due, 0) + otherDueSoon.reduce((s, r) => s + r.balance_due, 0),
      reportedCount: reportedClaims.length,
      reportedSum: reportedClaims.reduce((s, r) => s + r.amount, 0),
    };
  }, [rows, otherRows, pendingReports]);

  // ── Detail view: group filtered statements by urgency bucket ─────────────
  const buckets = useMemo(() => {
    const defs: { label: string; labelClass: string; borderClass: string; test: (d: number | null) => boolean }[] = [
      { label: "31+ days overdue",  labelClass: "text-red-700",    borderClass: "border-l-red-600",    test: (d) => d !== null && d >= 30 },
      { label: "Overdue",           labelClass: "text-orange-700", borderClass: "border-l-orange-500", test: (d) => d !== null && d >= 0 && d < 30 },
      { label: "Due within 7 days", labelClass: "text-amber-700",  borderClass: "border-l-amber-500",  test: (d) => d !== null && d < 0 && d >= -7 },
      { label: "Not due yet",       labelClass: "text-emerald-700",borderClass: "border-l-emerald-500",test: (d) => d === null || d < -7 },
    ];
    return defs
      .map((d) => ({ ...d, rows: filtered.filter((r) => d.test(r.days_overdue)) }))
      .filter((b) => b.rows.length > 0);
  }, [filtered]);

  // Which row's collapsed "reported paid" banner is expanded (one at a time,
  // matching the existing single-open pattern used for the query panel).
  const [expandedReportId, setExpandedReportId] = useState<string | null>(null);
  // The report being reviewed in the side drawer. Reviewing happens here, on
  // the receivables page, so the invoice row behind it visibly updates when
  // accounts record the payment, instead of sending them to the Queries page.
  const [reviewing, setReviewing] = useState<PendingPaymentReport | null>(null);

  const [callStates, setCallStates] = useState<Record<string, CustomerCallState>>({});
  const [canLogCalls, setCanLogCalls] = useState(false);
  const [callChip, setCallChip] = useState<CallChip>("all");
  const [ageingSort, setAgeingSort] = useState<"owed" | "quiet">("owed");

  // ── Ageing view: group filtered statements by customer ──────────────────
  const agingRows = useMemo((): AgingRow[] => {
    const byCustomer = new Map<string, AgingRow>();
    const overdue = new Set<string>();
    for (const r of filtered) {
      const party = partyOf(r);
      const key = customerKeyOf(r);
      if (!byCustomer.has(key)) {
        byCustomer.set(key, {
          key,
          references: [],
          customerName: customerName(party.lead),
          call: bestContact(contactsOf(r, savedContacts)),
          status: { key: "none" },
          last: callStates[key]?.last ?? null,
          reminderAt: null,
          avgKey: party.lead?.id ?? party.id,
          invoiceCount: 0,
          notDue: 0, d1_15: 0, d16_30: 0, d31_45: 0, d45plus: 0, total: 0,
        });
      }
      const row = byCustomer.get(key)!;
      if (!row.references.includes(party.number)) row.references.push(party.number);
      row.invoiceCount += 1;
      if ((r.days_overdue ?? 0) > 0) overdue.add(key);
      if (r.last_reminder_sent_at && (!row.reminderAt || r.last_reminder_sent_at > row.reminderAt)) row.reminderAt = r.last_reminder_sent_at;
      const d = r.days_overdue ?? -1;
      if (d < 0)        row.notDue  += r.balance_due;
      else if (d <= 15) row.d1_15   += r.balance_due;
      else if (d <= 30) row.d16_30  += r.balance_due;
      else if (d <= 45) row.d31_45  += r.balance_due;
      else              row.d45plus += r.balance_due;
      row.total += r.balance_due;
    }
    const today = todayIST();
    for (const row of byCustomer.values()) {
      row.status = callStatus(callStates[row.key], { today, hasPhone: !!row.call, overdue: overdue.has(row.key) });
    }
    // Sort: worst bucket first (>45d), then 31-45, etc. "Not contacted longest"
    // puts never-contacted customers first.
    return Array.from(byCustomer.values()).sort((a, b) => {
      if (ageingSort === "quiet") {
        const gap = (a.last ? Date.parse(a.last.at) : 0) - (b.last ? Date.parse(b.last.at) : 0);
        if (gap !== 0) return gap;
      }
      if (b.d45plus !== a.d45plus) return b.d45plus - a.d45plus;
      if (b.d31_45 !== a.d31_45)  return b.d31_45 - a.d31_45;
      return b.total - a.total;
    });
  }, [filtered, savedContacts, callStates, ageingSort]);

  const shownAgingRows = useMemo(
    () => (callChip === "all" ? agingRows : agingRows.filter((r) => r.status.key === callChip)),
    [agingRows, callChip],
  );

  // Built from every open row, not the filtered ones: a call covers all of it.
  const panel = useMemo(
    () => (panelKey ? panelCustomer(rows, panelKey, savedContacts) : null),
    [rows, panelKey, savedContacts],
  );

  const agingMaxes = useMemo(() => ({
    d1_15: Math.max(0, ...agingRows.map((r) => r.d1_15)),
    d16_30: Math.max(0, ...agingRows.map((r) => r.d16_30)),
    d31_45: Math.max(0, ...agingRows.map((r) => r.d31_45)),
    d45plus: Math.max(0, ...agingRows.map((r) => r.d45plus)),
  }), [agingRows]);

  const openPayDialog = (row: ReceivableRow) => setPayRow(row);

  const sendReminder = async (row: ReceivableRow) => {
    setRemindingId(row.id);
    try {
      // One email covers everything this booking aggregator has not paid.
      if (row.booking_aggregator) {
        const res = await fetch(`/api/booking-aggregators/${row.booking_aggregator.id}/reminder`, { method: "POST" });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || "Failed");
        toast.success(`Reminder sent to ${row.booking_aggregator.name} for ${json.data.count} booking(s)`);
        await load();
        return;
      }
      // A booking's PI is reminded through the receivable route, which knows how to
      // find its customer; the statement route would refuse it.
      const url = row.booking
        ? `/api/accounting/receivables/booking_pi/${row.id}/reminder`
        : `/api/billing-statements/${row.id}/send-reminder`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (res.status === 409 && "voParty" in json) {
        toast.error(json.error, {
          duration: 10000,
          action: { label: "Open reminders", onClick: () => { window.location.href = `/aggregators/reminders${json.voParty ? `?party=${encodeURIComponent(json.voParty)}` : ""}`; } },
        });
        return;
      }
      if (!res.ok) throw new Error(json.error || "Failed");
      // The two routes answer in different shapes.
      const sent = json.data ?? json;
      const emailSent = sent.email_sent ?? sent.emailSent;
      const whatsAppSent = sent.whatsapp_sent ?? sent.whatsAppSent;
      const channels = [emailSent && "email", whatsAppSent && "WhatsApp"].filter(Boolean).join(" + ");
      toast.success(`${sent.tone ?? sent.toneLabel} sent via ${channels || "no channel"}`);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to send reminder");
    } finally {
      setRemindingId(null);
    }
  };

  const openHistory = (row: { id: string; statement_number: string }) => setHistoryRow(row);

  /**
   * "Report paid" on an OtherReceivableRow — a security deposit or a top-up
   * reports straight against its own row (no invoice to allocate to), but an
   * ad-hoc invoice needs a billing_statement to attach the claim to. A
   * still-draft invoice (never emailed, never marked sent) doesn't have one
   * yet — which is the normal case here: someone paid an invoice that was
   * handed over outside the CRM, and nobody went back to click Mark as Sent
   * first.
   *
   * Reporting a payment is itself proof the invoice reached the customer,
   * so this promotes the invoice to "sent" first (the same mirror-creation
   * path Mark as Sent uses — idempotent if it's already sent) and only then
   * opens the report dialog against the resulting statement.
   */
  const openReportForOtherRow = async (row: OtherReceivableRow) => {
    if (row.kind !== "adhoc_invoice") {
      setReportDepositRow(row);
      return;
    }
    setPromotingAdhocId(row.id);
    try {
      const res = await fetch(`/api/invoices/${row.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "sent" }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to prepare this invoice for reporting");
      if (!json.billing_statement_id) {
        throw new Error("Couldn't find or create a statement for this invoice — try again, or check with an admin");
      }
      setReportAdhocStatementId(json.billing_statement_id);
      setReportDepositRow(row);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to prepare this invoice for reporting");
    } finally {
      setPromotingAdhocId(null);
    }
  };

  const exportCsv = () => {
    window.location.href = "/api/accounting/receivables/export";
  };

  const openResendDialog = (row: ReceivableRow) => {
    setResendRow(row);
    setResendPreview(null);
    setResendPreviewError(null);
    setResendCc("");
    setResendNewLink(false);
    setResendRecipients(new Set(candidateRecipients(partyOf(row).lead)));
  };

  const toggleResendRecipient = (email: string) => {
    setResendRecipients((prev) => {
      const next = new Set(prev);
      if (next.has(email)) next.delete(email); else next.add(email);
      return next;
    });
  };

  const submitResend = async () => {
    if (!resendRow) return;
    if (resendRecipients.size === 0) { toast.error("Select at least one recipient"); return; }
    setResendSubmitting(true);
    const ccList = resendCc.split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
    const toList = Array.from(resendRecipients);
    const hasGst = !!resendRow.gst_invoice_number;

    // New-link path: cancel old link, create fresh one, resend invoice
    if (!hasGst && resendNewLink) {
      try {
        const res = await fetch(`/api/billing-statements/${resendRow.id}/reissue-payment-link`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ to: toList, cc: ccList.length > 0 ? ccList : undefined }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Failed");
        const sentTo = json.emailedTo || "";
        toastSendResult(json.warnings, `Fresh payment link created and resent${sentTo ? ` to ${sentTo}` : ""}${ccList.length > 0 ? ` (CC: ${ccList.join(", ")})` : ""}`);
        setResendRow(null);
        await load();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Failed to re-issue payment link");
      } finally {
        setResendSubmitting(false);
      }
      return;
    }

    const endpoint = hasGst
      ? `/api/billing-statements/${resendRow.id}/resend-gst-invoice`
      : `/api/billing-statements/${resendRow.id}/send-proforma`;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: toList, cc: ccList.length > 0 ? ccList : undefined }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed");
      const sentTo = json.emailedTo || json.emailed_to || "";
      toastSendResult(json.warnings, `${isGstRoute(resendRow) ? "GST invoice" : "Proforma"} resent${sentTo ? ` to ${sentTo}` : ""}${ccList.length > 0 ? ` (CC: ${ccList.join(", ")})` : ""}`);
      setResendRow(null);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to resend");
    } finally {
      setResendSubmitting(false);
    }
  };

  return (
    <div className="space-y-6 p-6">
      <PageBreadcrumb resetTo={{ label: "Receivables" }} />
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Accounts Receivable</h1>
        <p className="text-muted-foreground">Track outstanding payments, record offline receipts, and follow up on overdue invoices.</p>
      </div>

      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <button
            type="button"
            onClick={() => setFilter("overdue_30")}
            className="text-left rounded-xl border border-red-200 border-l-4 border-l-red-600 bg-red-50 p-3.5 hover:bg-red-100/60 transition"
          >
            <div className="text-[11px] font-semibold uppercase tracking-wide text-red-800">31+ days overdue</div>
            <div className="text-lg font-bold text-red-900 mt-0.5">{kpis.overdue30Count} · {formatCurrency(kpis.overdue30Sum)}</div>
          </button>
          <button
            type="button"
            onClick={() => setFilter("reported")}
            className="text-left rounded-xl border border-amber-200 border-l-4 border-l-amber-500 bg-amber-50 p-3.5 hover:bg-amber-100/60 transition"
          >
            <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-800">Reported — needs verification</div>
            <div className="text-lg font-bold text-amber-900 mt-0.5">{kpis.reportedCount} · {formatCurrency(kpis.reportedSum)}</div>
          </button>
          <button
            type="button"
            onClick={() => setFilter("due_soon")}
            className="text-left rounded-xl border border-teal-200 border-l-4 border-l-teal-600 bg-teal-50 p-3.5 hover:bg-teal-100/60 transition"
          >
            <div className="text-[11px] font-semibold uppercase tracking-wide text-teal-800">Due within 7 days</div>
            <div className="text-lg font-bold text-teal-900 mt-0.5">{kpis.dueSoonCount} · {formatCurrency(kpis.dueSoonSum)}</div>
          </button>
          <Card className="border-l-4 border-l-orange-500">
            <CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">Overdue (under 30d)</CardTitle></CardHeader>
            <CardContent><div className="text-lg font-bold text-orange-700">{kpis.overdueUnder30Count} · {formatCurrency(kpis.overdueUnder30Sum)}</div></CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-muted-foreground">Total outstanding</CardTitle></CardHeader>
            <CardContent>
              <div className="text-lg font-bold text-teal-700">
                {summary.count + (otherSummary?.count ?? 0)} open · {formatCurrency(summary.total_outstanding + (otherSummary?.total_outstanding ?? 0))}
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            onClick={() => setFilter(f.key)}
            className={`px-3 py-1.5 rounded-full text-sm border transition ${
              filter === f.key
                ? "bg-teal-700 text-white border-teal-700"
                : "bg-white text-gray-700 border-gray-300 hover:border-teal-500"
            }`}
            title={f.hint}
          >
            {f.label}
          </button>
        ))}
        <div className="ml-auto flex items-center gap-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search contract, statement/invoice #, customer"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-8 w-72"
            />
          </div>
          {filter !== "paid" && filter !== "written_off" && filter !== "cancelled" && (
            <div className="flex items-center border rounded-md overflow-hidden">
              <button
                onClick={() => setViewMode("detail")}
                title="Detailed statement view"
                className={`px-2.5 py-1.5 text-xs flex items-center gap-1 transition ${viewMode === "detail" ? "bg-teal-700 text-white" : "bg-white text-gray-600 hover:bg-gray-50"}`}
              >
                <LayoutList className="h-3.5 w-3.5" /> Detail
              </button>
              <button
                onClick={() => setViewMode("ageing")}
                title="Ageing bucket view — grouped by customer"
                className={`px-2.5 py-1.5 text-xs flex items-center gap-1 border-l transition ${viewMode === "ageing" ? "bg-teal-700 text-white" : "bg-white text-gray-600 hover:bg-gray-50"}`}
              >
                <BarChart2 className="h-3.5 w-3.5" /> Ageing
              </button>
            </div>
          )}
          {filter !== "paid" && filter !== "written_off" && filter !== "cancelled" && (
            <Button variant="outline" size="sm" onClick={exportCsv} title="Download AR aging report as CSV">
              <Download className="h-4 w-4 mr-1" /> Export CSV
            </Button>
          )}
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          {filter === "paid" ? (
            <PaidTab search={search} onOpenHistory={openHistory} />
          ) : filter === "written_off" ? (
            <WrittenOffStatementsPanel search={search} onOpenHistory={openHistory} />
          ) : filter === "cancelled" ? (
            <CancelledStatementsPanel search={search} onOpenHistory={openHistory} />
          ) : loading ? (
            <div className="p-8 text-center text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin inline mr-2" /> Loading…</div>
          ) : filtered.length === 0 ? (
            <div className="p-12 text-center text-muted-foreground">
              {rows.length === 0
                ? "No outstanding receivables — every finalized statement is paid in full. 🎉"
                : "No statements match this filter."}
            </div>
          ) : viewMode === "ageing" ? (
            /* ── Ageing view ── */
            <div className="overflow-x-auto">
              {canLogCalls && (
                <div className="sticky left-0 flex flex-wrap items-center gap-1.5 border-b px-4 py-2">
                  {CALL_CHIPS.map((c) => (
                    <button
                      key={c.key}
                      type="button"
                      aria-pressed={callChip === c.key}
                      onClick={() => setCallChip(c.key)}
                      className={`min-h-9 rounded-full border px-3 text-xs font-semibold ${callChip === c.key ? "border-teal-700 bg-teal-700 text-white" : "bg-white text-gray-600 hover:bg-gray-50"}`}
                    >
                      {c.label} <span className="opacity-70">{c.key === "all" ? agingRows.length : agingRows.filter((r) => r.status.key === c.key).length}</span>
                    </button>
                  ))}
                  <select
                    aria-label="Sort customers"
                    value={ageingSort}
                    onChange={(e) => setAgeingSort(e.target.value as "owed" | "quiet")}
                    className="ml-auto h-9 rounded-md border border-input bg-background px-2 text-xs"
                  >
                    <option value="owed">Sort: oldest dues first</option>
                    <option value="quiet">Sort: not contacted longest</option>
                  </select>
                </div>
              )}
              <table className="w-full text-sm">
                <thead className="bg-gray-50 text-xs uppercase text-gray-600 border-b">
                  <tr>
                    <th className="px-4 py-3 text-left">Customer</th>
                    <th className="px-4 py-3 text-left">Who to call</th>
                    {canLogCalls && <th className="px-4 py-3 text-left">Last contact</th>}
                    <th className="px-4 py-3 text-right text-emerald-700">Not due</th>
                    <th className="px-4 py-3 text-right text-yellow-700">1–15 days</th>
                    <th className="px-4 py-3 text-right text-orange-700">16–30 days</th>
                    <th className="px-4 py-3 text-right text-red-700">31–45 days</th>
                    <th className="px-4 py-3 text-right text-red-900">45+ days</th>
                    <th className="px-4 py-3 text-right font-semibold">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {shownAgingRows.map((r) => {
                    const avg = avgDays[r.avgKey];
                    return (
                      <tr key={r.key} className="hover:bg-gray-50 cursor-pointer" onClick={() => setPanelKey(r.key)}>
                        <td className="px-4 py-3">
                          <button type="button" className="text-left font-medium text-teal-700 hover:underline">
                            {r.customerName}
                          </button>
                          <div className="text-xs text-muted-foreground">
                            {r.references.join(", ")} · {r.invoiceCount} open
                          </div>
                          {avg !== undefined && (
                            <div className={`text-[10px] mt-0.5 font-medium ${avg > 0 ? "text-red-600" : "text-emerald-600"}`}>
                              avg {avg > 0 ? `${avg}d late` : `${Math.abs(avg)}d early`}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {r.call ? (
                            <>
                              <div className="text-sm">{r.call.name} <span className="text-xs text-muted-foreground capitalize">{r.call.role}</span></div>
                              <a href={`tel:${r.call.phone}`} onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-1 text-sm font-semibold text-teal-700">
                                <Phone className="h-3.5 w-3.5" /> {r.call.phone}
                              </a>
                            </>
                          ) : (
                            <Badge variant="outline" className="border-red-200 bg-red-50 text-red-700">No phone number</Badge>
                          )}
                        </td>
                        {canLogCalls && (
                          <td className="px-4 py-3 whitespace-nowrap">
                            <CallStatusBadge status={r.status} />
                            <LastContactLine last={r.last} reminderAt={r.reminderAt} />
                          </td>
                        )}
                        <td className="px-4 py-3 text-right whitespace-nowrap text-emerald-700">{r.notDue > 0 ? formatCurrency(r.notDue) : <span className="text-gray-300">—</span>}</td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {ageingHeatCell(r.d1_15, agingMaxes.d1_15, "d1_15")}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {ageingHeatCell(r.d16_30, agingMaxes.d16_30, "d16_30")}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {ageingHeatCell(r.d31_45, agingMaxes.d31_45, "d31_45")}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {ageingHeatCell(r.d45plus, agingMaxes.d45plus, "d45plus")}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap font-semibold text-teal-700">{formatCurrency(r.total)}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-gray-50 border-t font-semibold text-xs">
                  <tr>
                    <td colSpan={canLogCalls ? 3 : 2} className="px-4 py-2 text-muted-foreground">Totals ({shownAgingRows.length} customers)</td>
                    {(["notDue","d1_15","d16_30","d31_45","d45plus","total"] as const).map((k) => (
                      <td key={k} className="px-4 py-2 text-right">
                        {formatCurrency(shownAgingRows.reduce((s, r) => s + r[k], 0))}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              </table>
            </div>
          ) : (
            /* ── Detail view ── */
            <div className="flex flex-col gap-5 p-4">
              {buckets.map((bucket) => (
                <div key={bucket.label}>
                  <div className={`text-xs font-semibold uppercase tracking-wide mb-2 ${bucket.labelClass}`}>
                    {bucket.label} <span className="text-muted-foreground font-medium">({bucket.rows.length})</span>
                  </div>
                  <div className="flex flex-col gap-2">
                    {bucket.rows.map((r) => {
                      const party = partyOf(r);
                      // Same customer-level key as the Ageing view — see note there.
                      const avg = avgDays[party.lead?.id ?? party.id];
                      const reports = reportsForRow(r);
                      const reportOpen = expandedReportId === r.id;
                      // Only a report still waiting on accounts earns the loud
                      // treatment; a closed one is history and stays quiet.
                      const unverified = reports.filter((x) => x.status === "reported");
                      const firstUnverified = unverified[0];
                      return (
                        <div
                          key={r.id}
                          className={`rounded-xl border overflow-hidden ${bucket.borderClass} border-l-4 ${
                            unverified.length > 0 ? "ring-2 ring-amber-300" : ""
                          }`}
                        >
                          {firstUnverified ? (
                            <div className="flex items-center justify-between gap-3 flex-wrap px-3.5 py-2 text-xs bg-amber-100 text-amber-900 border-b border-amber-300">
                              <button
                                type="button"
                                onClick={() => setExpandedReportId(reportOpen ? null : r.id)}
                                className="text-left flex items-start gap-1.5 min-w-0"
                              >
                                <AlertTriangle className="h-3.5 w-3.5 mt-0.5 flex-none" />
                                <span>
                                  <span className="font-semibold">Payment reported, needs bank check:</span>{" "}
                                  {formatCurrency(firstUnverified.amount)} ·{" "}
                                  {STATEMENT_PAYMENT_MODE_LABELS[firstUnverified.payment_mode] ?? firstUnverified.payment_mode} ·{" "}
                                  {formatDate(firstUnverified.paid_on)} · by {firstUnverified.created_by.full_name}
                                  {firstUnverified.created_at && ` · ${waitingDays(firstUnverified.created_at)}d waiting`}
                                  {unverified.length > 1 && ` · +${unverified.length - 1} more`}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setReviewing(firstUnverified)}
                                className="flex-none rounded-md border border-amber-400 bg-white px-2.5 py-1 font-medium hover:bg-amber-50"
                              >
                                Review report
                              </button>
                            </div>
                          ) : reports.length > 0 ? (
                            <button
                              type="button"
                              onClick={() => setExpandedReportId(reportOpen ? null : r.id)}
                              className="block w-full text-left px-3.5 py-1.5 text-xs font-medium border-b bg-muted/40 text-muted-foreground border-border"
                            >
                              Payment report closed — {reportOpen ? "hide" : "view"}
                            </button>
                          ) : null}
                          {reportOpen && (
                            <div className="px-3.5 py-2 border-b bg-amber-50/40 space-y-1.5">
                              {reports.map((rep) => (
                                <ReportedPaymentLine key={rep.id} rep={rep} onOpen={setReviewing} />
                              ))}
                            </div>
                          )}

                          <div className="p-3.5 flex items-start justify-between gap-4 flex-wrap">
                            <div className="flex-1 min-w-[260px]">
                              <div className="flex items-baseline gap-1.5 flex-wrap">
                                <Link href={party.href} className="font-semibold text-sm text-gray-900 hover:underline">
                                  {party.number}
                                </Link>
                                {party.kind === "proposal" && (
                                  <Badge variant="outline" className="text-[10px]">Proposal PI</Badge>
                                )}
                                {party.kind === "invoice" && (
                                  <Badge variant="outline" className="text-[10px]">Ad-hoc Invoice</Badge>
                                )}
                                {party.kind === "booking" && (
                                  <Badge variant="outline" className="text-[10px]">Booking PI</Badge>
                                )}
                                {party.kind === "case" && (
                                  <Badge variant="outline" className="text-[10px]">VO Case</Badge>
                                )}
                                {party.kind === "aggregator" && (
                                  <Badge variant="outline" className="text-[10px]">Aggregator</Badge>
                                )}
                                {(() => {
                                  const it = rowInvoiceType(r);
                                  if (!it) return null;
                                  return (
                                    <Badge
                                      variant="outline"
                                      className={`text-[10px] ${INVOICE_TYPE_COLORS[it.type]}`}
                                      title={it.tip}
                                    >
                                      {INVOICE_TYPE_LABELS[it.type]}
                                    </Badge>
                                  );
                                })()}
                                <span className="text-sm text-gray-700">— {customerName(party.lead)}</span>
                              </div>

                              <div className="text-xs text-muted-foreground mt-1 flex items-center gap-1.5 flex-wrap">
                                {/* A GST invoice number can be present regardless of billing_mode —
                                    gst_direct issues it directly, but proforma_first contracts get
                                    one too once accounts uploads it via the Tally Inbox handoff. The
                                    invoice number, once it exists, always wins over the proforma link. */}
                                {r.gst_invoice_number ? (
                                  <Link href={`/api/billing-statements/${r.id}/gst-invoice-pdf`} target="_blank" className="text-teal-700 hover:underline font-mono flex items-center gap-1">
                                    {r.gst_invoice_number}
                                    <FileDown className="h-3 w-3" />
                                  </Link>
                                ) : r.contract?.billing_mode === "gst_direct" && !hasLivePi(r) ? (
                                  <span className="font-mono">GST Pending</span>
                                ) : (
                                  <Link href={`/api/billing-statements/${r.id}/proforma-pdf`} target="_blank" className="text-teal-700 hover:underline font-mono flex items-center gap-1">
                                    {r.statement_number}
                                    <FileDown className="h-3 w-3" />
                                  </Link>
                                )}
                                <span>· <span className="capitalize">{r.statement_type}</span></span>
                                <span>· period {formatDate(r.period_start)}–{formatDate(r.period_end)}</span>
                                <span>· due {r.due_date ? formatDate(r.due_date) : "—"}</span>
                                {(() => {
                                  const call = bestContact(contactsOf(r, savedContacts));
                                  return call ? (
                                    <a href={`tel:${call.phone}`} className="font-semibold text-teal-700">
                                      · {call.name} {call.phone}
                                    </a>
                                  ) : (
                                    <span className="text-red-600">· no phone number</span>
                                  );
                                })()}
                                <button
                                  type="button"
                                  onClick={() => setPanelKey(customerKeyOf(r))}
                                  className="inline-flex items-center gap-1 rounded-md border border-teal-200 px-2 py-0.5 font-medium text-teal-700 hover:bg-teal-50"
                                >
                                  <Users className="h-3 w-3" /> Contacts
                                </button>
                              </div>
                              {canLogCalls && (
                                <div className="mt-1"><LastContactLine last={callStates[customerKeyOf(r)]?.last} /></div>
                              )}

                              {(r.invoice?.primary_head || r.invoice?.attributed_contract) && (
                                <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                                  {r.invoice?.primary_head && (
                                    <Badge
                                      variant="outline"
                                      title={r.invoice.internal_notes ? `Internal note: ${r.invoice.internal_notes}` : undefined}
                                      className={`text-[10px] ${ACCOUNTING_HEAD_COLORS[r.invoice.primary_head as AccountingHead] || ""}`}
                                    >
                                      {ACCOUNTING_HEAD_LABELS[r.invoice.primary_head as AccountingHead] || r.invoice.primary_head}
                                    </Badge>
                                  )}
                                  {/* An ad-hoc invoice billing a contract charge stays owned by the
                                      invoice (party is the lead), so surface the contract it was
                                      attributed to — otherwise the link is invisible here. */}
                                  {r.invoice?.attributed_contract && (
                                    <Link
                                      href={`/contracts/${r.invoice.attributed_contract.id}`}
                                      title={
                                        r.invoice.attribution_purpose
                                          ? `Attributed as: ${ADHOC_ATTRIBUTION_PURPOSE_LABELS[r.invoice.attribution_purpose]}`
                                          : undefined
                                      }
                                    >
                                      <Badge variant="outline" className="text-[10px] border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100">
                                        → {r.invoice.attributed_contract.contract_number}
                                      </Badge>
                                    </Link>
                                  )}
                                </div>
                              )}

                              <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                                {daysOverdueBadge(r.days_overdue)}
                                <BillingLifecycleStatus
                                  status={r.status}
                                  payment_status={r.payment_status}
                                  proforma_sent_at={r.proforma_sent_at}
                                  proforma_viewed_at={r.proforma_viewed_at}
                                  gst_invoice_viewed_at={r.gst_invoice_viewed_at}
                                  gst_invoice_number={r.gst_invoice_number}
                                  pi_cancelled_at={r.pi_cancelled_at}
                                  accounted={r.accounted}
                                />
                                {(r.pending_deposit_adjustments?.length ?? 0) > 0 && (() => {
                                  const adjustments = r.pending_deposit_adjustments!;
                                  const total = adjustments.reduce((s, a) => s + a.amount, 0);
                                  const badge = (
                                    <Badge
                                      variant="outline"
                                      className="text-[10px] gap-1 border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                                      title={adjustments
                                        .map((a) => `${formatCurrency(a.amount)} requested by ${a.requested_by_name ?? "—"} on ${formatDate(a.requested_at)}`)
                                        .join(" · ")}
                                    >
                                      <Wallet className="h-3 w-3" />
                                      {formatCurrency(total)} adjustment pending approval
                                    </Badge>
                                  );
                                  return r.contract?.id ? (
                                    <Link href={`/contracts/${r.contract.id}`}>{badge}</Link>
                                  ) : badge;
                                })()}
                                {r.pi_cancel_requested_at && (
                                  <div className="mt-1.5 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
                                    <Badge variant="outline" className="text-[10px] gap-1 border-amber-300 bg-white text-amber-800 mr-1.5">
                                      <Ban className="h-3 w-3" /> Cancellation awaiting approval
                                    </Badge>
                                    {formatDate(r.pi_cancel_requested_at)}
                                    {r.pi_cancel_requested_by_user?.full_name ? ` · ${r.pi_cancel_requested_by_user.full_name}` : ""}
                                    {r.pi_cancel_reason ? ` — “${r.pi_cancel_reason}”` : ""}
                                    <div className="text-[11px] text-amber-800/80">
                                      {r.pi_cancel_requested_by === me.id
                                        ? "Another admin has to approve. You can withdraw this request."
                                        : "Needs an admin other than the requester. The invoice is still live."}
                                    </div>
                                  </div>
                                )}
                                {r.cancellation_requested_at && (
                                  <div className="mt-1.5 rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-800">
                                    <Badge variant="outline" className="text-[10px] gap-1 border-red-300 bg-white text-red-700 mr-1.5">
                                      <Ban className="h-3 w-3" /> Cancellation requested
                                    </Badge>
                                    {formatDate(r.cancellation_requested_at)}
                                    {r.cancellation_requested_by_user?.full_name ? ` · ${r.cancellation_requested_by_user.full_name}` : ""}
                                    {r.cancellation_reason ? ` — “${r.cancellation_reason}”` : ""}
                                    <div className="text-[11px] text-red-700/80">Reminders stopped. Waiting for Accounts to upload the credit note.</div>
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="text-left sm:text-right w-full sm:w-auto sm:min-w-[150px]">
                              <div className="flex items-baseline gap-2 justify-start sm:justify-end flex-wrap">
                                <div className="text-lg font-bold text-teal-700">{formatCurrency(r.balance_due)}</div>
                                {r.amount_paid > 0 && (
                                  <button
                                    onClick={() => setPaymentDetailRow(r)}
                                    className="text-[10px] font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 rounded-full px-2 py-0.5 whitespace-nowrap"
                                    title="View payment detail"
                                  >
                                    {formatCurrency(r.amount_paid)} paid
                                  </button>
                                )}
                              </div>
                              <div className="text-[10.5px] text-muted-foreground">
                                of {formatCurrency(r.total_amount)} total
                              </div>
                              <div className="text-[10.5px] text-muted-foreground mt-1.5">
                                Last sent {r.proforma_sent_at ? formatDate(r.proforma_sent_at) : "Never"}
                              </div>
                              {r.reminder_count > 0 && (
                                <div className="text-[10px] font-medium text-amber-700">+{r.reminder_count} reminder{r.reminder_count > 1 ? "s" : ""}</div>
                              )}
                              {avg !== undefined && (
                                <div className={`text-[10px] font-medium mt-1 ${avg > 0 ? "text-red-600" : "text-emerald-600"}`}>
                                  avg {avg > 0 ? `${avg}d late` : `${Math.abs(avg)}d early`}
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center justify-start sm:justify-end gap-1 px-3.5 py-2 border-t bg-gray-50/50 flex-wrap">
                            <Button size="sm" variant="ghost" onClick={() => sendReminder(r)} disabled={remindingId === r.id || !!r.cancellation_requested_at} title="Send next reminder now (bypasses 48h throttle)">
                              {remindingId === r.id ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : <Bell className="h-3.5 w-3.5 mr-1" />} Remind
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => openHistory(r)} title="View send history (reminders, proforma, GST invoice)">
                              <History className="h-3.5 w-3.5 mr-1" /> History
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => openResendDialog(r)} title={isGstRoute(r) ? "Resend GST invoice" : "Resend proforma email"}>
                              <Send className="h-3.5 w-3.5 mr-1" /> Resend
                            </Button>
                            <InboxQueryButton
                              open={queryRowId === r.id}
                              openCount={r.open_query_count ?? 0}
                              onToggle={() => setQueryRowId(queryRowId === r.id ? null : r.id)}
                              title="Raise or answer a question about this statement"
                            />
                            <span className="w-px h-4 bg-border mx-1" />
                            {canConvertPi && !!r.contract && hasLivePi(r) && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="border-amber-300 text-amber-700 hover:bg-amber-50"
                                onClick={() => setConvertRow(r)}
                                title="Cancel this PI and queue a GST invoice to the Tally Inbox"
                              >
                                <AlertTriangle className="h-3.5 w-3.5 mr-1" /> Convert to GST
                              </Button>
                            )}
                            {canCancel && r.pi_cancel_requested_at && canApproveInvoiceCancel(me.role, me.id, r.pi_cancel_requested_by) && (
                              <Button size="sm" variant="outline" className="border-red-200 text-red-700 hover:bg-red-50" onClick={() => decidePiCancel(r, "approve")} title="Approve cancelling this proforma">
                                <Ban className="h-3.5 w-3.5 mr-1" /> Approve cancel
                              </Button>
                            )}
                            {canCancel && r.pi_cancel_requested_at && (r.pi_cancel_requested_by === me.id || me.role === "admin") && (
                              <Button size="sm" variant="outline" onClick={() => decidePiCancel(r, "reject")} title={r.pi_cancel_requested_by === me.id ? "Take back your request" : "Keep this invoice"}>
                                <RotateCcw className="h-3.5 w-3.5 mr-1" /> {r.pi_cancel_requested_by === me.id ? "Withdraw request" : "Reject"}
                              </Button>
                            )}
                            {canCancel && r.cancellation_requested_at && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => withdrawCancellation(r)}
                                title="Take back the cancellation request"
                              >
                                <RotateCcw className="h-3.5 w-3.5 mr-1" /> Withdraw cancellation
                              </Button>
                            )}
                            {canCancel && ["pi", "gst"].includes(classifyForCancel(r).kind) && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="border-red-200 text-red-700 hover:bg-red-50"
                                onClick={() => setCancelRow(r)}
                                title={classifyForCancel(r).kind === "gst" ? "Ask Accounts to cancel this GST invoice with a credit note" : "Ask another admin to approve cancelling this proforma"}
                              >
                                <Ban className="h-3.5 w-3.5 mr-1" /> Cancel
                              </Button>
                            )}
                            {/*
                              Distinct from Record: that is the accounts-only
                              action that moves money, this is open to everyone
                              and moves nothing until accounts verify it.
                            */}
                            {unverified.length === 0 && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="border-teal-200 text-teal-700 hover:bg-teal-50"
                                onClick={() => setReportRow(r)}
                                title="Customer says they've paid outside the CRM — tell accounts"
                              >
                                <BadgeIndianRupee className="h-3.5 w-3.5 mr-1" /> Report paid
                              </Button>
                            )}
                            {canRecordPayment && (
                              <Button size="sm" onClick={() => openPayDialog(r)} title="Record offline payment" className="bg-teal-700 hover:bg-teal-800">
                                <IndianRupee className="h-3.5 w-3.5 mr-1" /> Record payment
                              </Button>
                            )}
                            {r.razorpay_payment_link_url && (
                              <a href={r.razorpay_payment_link_url} target="_blank" rel="noreferrer" className="text-xs font-medium text-muted-foreground hover:text-teal-700 px-2 flex items-center gap-1" title="Open Razorpay link">
                                Pay link <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </div>

                          {queryRowId === r.id && (
                            <div className="px-3.5 py-3 border-t bg-muted/20">
                              <QueryThreadPanel
                                entityType="billing_statement"
                                entityId={r.id}
                                onChanged={load}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <OtherReceivablesCard
        rows={filteredOtherRows}
        totalCount={otherRows.length}
        canRecordPayment={canRecordPayment}
        onRecorded={load}
        onReportDeposit={openReportForOtherRow}
        promotingId={promotingAdhocId}
        reportsForRow={reportsForOtherRow}
        onReviewReport={setReviewing}
      />

      <Sheet open={!!reviewing} onOpenChange={(o) => { if (!o) setReviewing(null); }}>
        <SheetContent side="right" className="w-full sm:max-w-md overflow-y-auto p-4">
          <SheetHeader className="mb-3">
            <SheetTitle className="text-base">
              Payment reported{reviewing ? ` · ${formatCurrency(reviewing.amount)}` : ""}
            </SheetTitle>
            <p className="text-xs text-muted-foreground">
              Check the bank statement, then record the payment, or tell the reporter it isn&apos;t there yet.
            </p>
          </SheetHeader>
          {reviewing?.query && (
            <QueryThreadPanel
              // Remount per report so a stale thread never flashes while the next loads.
              key={reviewing.id}
              entityType={reviewing.query.entity_type}
              entityId={reviewing.query.entity_id}
              initialQueryId={reviewing.query.id}
              // Refresh the list behind the drawer so the invoice row shows the effect.
              onChanged={load}
            />
          )}
        </SheetContent>
      </Sheet>

      <ReportPaymentDialog
        open={!!reportRow}
        onOpenChange={(o) => !o && setReportRow(null)}
        // Reports attach to the contract when there is one, so accounts can
        // reallocate to whichever invoice the money actually settles — the
        // reporter is not expected to know. Statements with no contract
        // (ad-hoc invoices, cases) fall back to the statement itself.
        entityType={reportRow?.contract?.id ? "contract" : "billing_statement"}
        entityId={reportRow ? reportRow.contract?.id ?? reportRow.id : null}
        partyLabel={
          reportRow
            ? `${customerName(partyOf(reportRow).lead)}${partyOf(reportRow).number ? ` · ${partyOf(reportRow).number}` : ""}`
            : null
        }
        suggestedAmount={reportRow?.balance_due ?? null}
        // They clicked Report paid on this invoice's row, which is the
        // strongest signal available for what the customer paid.
        defaultStatementId={reportRow?.id ?? null}
        contractId={reportRow?.contract?.id ?? null}
        onReported={load}
      />

      <ReportPaymentDialog
        open={!!reportDepositRow}
        onOpenChange={(o) => {
          if (!o) {
            setReportDepositRow(null);
            setReportAdhocStatementId(null);
          }
        }}
        // Deposits and top-ups report against their own row directly — no
        // invoice to allocate to. Ad-hoc invoices report against the
        // billing_statement openReportForOtherRow just promoted/found for
        // them.
        entityType={
          reportDepositRow?.kind === "adhoc_invoice"
            ? "billing_statement"
            : reportDepositRow?.kind === "topup"
              ? "deposit_topup"
              : "proposal_deposit"
        }
        entityId={
          reportDepositRow?.kind === "adhoc_invoice"
            ? reportAdhocStatementId
            : reportDepositRow?.id ?? null
        }
        partyLabel={
          reportDepositRow
            ? `${reportDepositRow.party_name} · ${reportDepositRow.reference} · ${
                reportDepositRow.kind === "adhoc_invoice"
                  ? "ad-hoc invoice"
                  : reportDepositRow.kind === "topup"
                    ? "deposit top-up"
                    : "security deposit"
              }`
            : null
        }
        suggestedAmount={reportDepositRow?.balance_due ?? null}
        onReported={load}
      />

      <PaymentDetailDialog
        row={paymentDetailRow && {
          ...paymentDetailRow,
          partyNumber: partyOf(paymentDetailRow).number,
          partyCustomerName: customerName(partyOf(paymentDetailRow).lead),
        }}
        onClose={() => setPaymentDetailRow(null)}
        onOpenHistory={openHistory}
      />

      <StatementTimelineDialog statement={historyRow} onClose={() => setHistoryRow(null)} />

      {convertRow && (
        <ConvertToGstEarlyDialog
          open
          onOpenChange={(o) => { if (!o) setConvertRow(null); }}
          statementId={convertRow.id}
          statementNumber={convertRow.statement_number}
          customerName={customerName(convertRow.contract?.lead)}
          customerEmail={convertRow.contract?.lead?.email}
          periodLabel={new Date(convertRow.period_start + "T00:00:00").toLocaleDateString("en-IN", {
            timeZone: "Asia/Kolkata", month: "short", year: "numeric",
          })}
          totalAmount={convertRow.total_amount}
          hasExistingPaymentLink={!!convertRow.razorpay_payment_link_url}
          onSuccess={() => { setConvertRow(null); load(); }}
        />
      )}

      {cancelRow && (
        <CancelInvoiceDialog
          open
          onOpenChange={(o) => { if (!o) setCancelRow(null); }}
          statementId={cancelRow.id}
          statementNumber={cancelRow.statement_number}
          customerName={customerName(partyOf(cancelRow).lead)}
          amountLabel={formatCurrency(cancelRow.balance_due)}
          hasPaymentLink={!!cancelRow.razorpay_payment_link_url}
          kind={classifyForCancel(cancelRow).kind === "gst" ? "gst" : "pi"}
          onSuccess={() => { setCancelRow(null); load(); }}
        />
      )}

      <CustomerPanel customer={panel} canEmail={canEmail} canLogCalls={canLogCalls} onClose={() => setPanelKey(null)} onChanged={load} />

      <Dialog open={!!resendRow} onOpenChange={(o) => !o && setResendRow(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Resend {resendRow && isGstRoute(resendRow) ? "GST Invoice" : "Proforma"} — {resendRow?.statement_number}
            </DialogTitle>
          </DialogHeader>
          {resendRow && (
            <div className="space-y-3">
              <div className="text-sm text-muted-foreground">
                {partyOf(resendRow).number} · {customerName(partyOf(resendRow).lead)}<br />
                Amount: <strong className="text-teal-700">{formatCurrency(resendRow.total_amount)}</strong>
                {resendRow.gst_invoice_number && (
                  <><br />GST Invoice: <strong>{resendRow.gst_invoice_number}</strong></>
                )}
              </div>
              <div className="rounded-md bg-gray-50 p-3 space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">To</p>
                {candidateRecipients(partyOf(resendRow).lead).length === 0 ? (
                  <p className="text-sm text-red-600">No email on file for this contact</p>
                ) : (
                  candidateRecipients(partyOf(resendRow).lead).map((email) => (
                    <label key={email} className="flex items-center gap-2 cursor-pointer text-sm">
                      <input
                        type="checkbox"
                        checked={resendRecipients.has(email)}
                        onChange={() => toggleResendRecipient(email)}
                      />
                      <span className="font-medium">{email}</span>
                      {email === partyOf(resendRow).lead?.email && (
                        <Badge variant="outline" className="text-[10px]">Primary</Badge>
                      )}
                    </label>
                  ))
                )}
              </div>
              {/* Payment link renewal option — only for proforma statements with an existing link, and only for roles allowed to reissue payment links */}
              {canRecordPayment && !resendRow.gst_invoice_number && !!resendRow.razorpay_payment_link_url && (
                <div className="rounded-md border border-blue-200 bg-blue-50 p-3 space-y-2">
                  <p className="text-xs font-medium text-blue-800">Payment link</p>
                  <div className="flex flex-col gap-1.5">
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="radio"
                        className="mt-0.5"
                        checked={!resendNewLink}
                        onChange={() => setResendNewLink(false)}
                      />
                      <span className="text-sm text-blue-900">
                        <span className="font-medium">Keep existing link</span>
                        <span className="text-blue-600 text-xs block">Resend the same payment link already sent</span>
                      </span>
                    </label>
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="radio"
                        className="mt-0.5"
                        checked={resendNewLink}
                        onChange={() => setResendNewLink(true)}
                      />
                      <span className="text-sm text-blue-900">
                        <span className="font-medium">Generate fresh payment link</span>
                        <span className="text-blue-600 text-xs block">Cancel the old link · create a new 180-day link · resend invoice with new QR code</span>
                      </span>
                    </label>
                  </div>
                </div>
              )}
              <div>
                <Label>CC (optional)</Label>
                <Input
                  value={resendCc}
                  onChange={(e) => setResendCc(e.target.value)}
                  placeholder="e.g. accounts@company.com, manager@company.com"
                />
                <p className="text-xs text-muted-foreground mt-1">Separate multiple addresses with commas</p>
              </div>
              {resendRecipients.size > 0 && (
                <SendPreviewPanel preview={resendPreview} loading={resendPreviewLoading} error={resendPreviewError} />
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setResendRow(null)} disabled={resendSubmitting}>Cancel</Button>
            <Button onClick={submitResend} disabled={resendSubmitting || resendRecipients.size === 0}>
              {resendSubmitting
                ? <><Loader2 className="h-4 w-4 animate-spin mr-2" />Sending…</>
                : resendNewLink && !resendRow?.gst_invoice_number
                  ? <><RotateCcw className="h-4 w-4 mr-2" />Resend with New Link</>
                  : <><Send className="h-4 w-4 mr-2" />Send</>
              }
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <RecordPaymentDialog
        open={!!payRow}
        onOpenChange={(o) => !o && setPayRow(null)}
        statementId={payRow?.id ?? null}
        statementNumber={payRow?.statement_number}
        partyLabel={payRow ? `${partyOf(payRow).number} · ${customerName(partyOf(payRow).lead)}` : null}
        balanceDue={payRow?.balance_due ?? null}
        onSuccess={load}
      />
    </div>
  );
}


/**
 * One line of history about a reported payment, shown on the transaction it
 * was raised against.
 *
 * A settled report is deliberately kept visible for a while rather than
 * dropped the moment it is answered. "Accounts looked and found nothing" is
 * the most useful thing that can come back to whoever reported it, and it
 * used to be written to the thread and then never surfaced anywhere the
 * reporter would look.
 */
/** Whole days since a report was raised, for the "waiting" label. */
function waitingDays(createdAt: string): number {
  return Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 86_400_000));
}

function ReportedPaymentLine({ rep, onOpen }: { rep: PendingPaymentReport; onOpen?: (rep: PendingPaymentReport) => void }) {
  const settled = rep.status !== "reported";
  const tone = rep.status === "reported"
    ? "text-amber-900"
    : rep.status === "verified"
      ? "text-green-900"
      : "text-red-900";
  const Icon = rep.status === "reported" ? AlertTriangle : rep.status === "verified" ? CheckCircle2 : XCircle;
  const headline = rep.status === "reported"
    ? `${formatCurrency(rep.amount)} reported paid, not yet verified`
    : rep.status === "verified"
      ? `${formatCurrency(rep.amount)} reported and verified`
      : `${formatCurrency(rep.amount)} reported — accounts found no such payment`;

  return (
    <div className={`flex items-start gap-2 text-xs ${tone}`}>
      <Icon className="h-3.5 w-3.5 mt-0.5 flex-none" />
      <span>
        <span className="font-semibold">{headline}</span>
        {" — "}
        {STATEMENT_PAYMENT_MODE_LABELS[rep.payment_mode] ?? rep.payment_mode}
        {" on "}{formatDate(rep.paid_on)}, by {rep.created_by.full_name}.
        {rep.payer_differs && rep.payer_name && (
          <> Paid from <span className="font-medium">{rep.payer_name}</span>.</>
        )}
        {settled && rep.reviewed_by && rep.reviewed_at && (
          <> Closed by {rep.reviewed_by.full_name} on {formatDate(rep.reviewed_at)}.</>
        )}
        {settled && rep.resolution_note && <span className="block italic">&ldquo;{rep.resolution_note}&rdquo;</span>}
        {" "}
        {onOpen ? (
          <button type="button" onClick={() => onOpen(rep)} className="underline hover:no-underline">
            {settled ? "Open the thread" : "Open to verify"}
          </button>
        ) : (
          <a href={`/queries?open=${rep.query?.id}`} className="underline hover:no-underline">
            {settled ? "Open the thread" : "Open to verify"}
          </a>
        )}
        {!settled && (
          <span className="opacity-80"> · Balance is unchanged until accounts confirm it.</span>
        )}
      </span>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
// Other receivables — deposits, top-ups, ad-hoc PIs
// ─────────────────────────────────────────────────────────────────────────


interface OtherSummary {
  total_outstanding: number;
  count: number;
  overdue: number;
  stale: number;
}


/**
 * Receivables that live outside billing_statements. Kept in their own card
 * rather than merged into the statement table — they have no GST invoice,
 * no proforma lifecycle and no partial payments, so most statement columns
 * would be empty for them.
 *
 * Open by default, and its header stats are computed from the (filter/search
 * -aware) `rows` it's given rather than a separate unfiltered summary — this
 * card used to start collapsed and never respond to the page's filter tabs
 * or search box, which was as good as invisible to anyone not already
 * looking for it.
 */
function OtherReceivablesCard({ rows, totalCount, canRecordPayment, onRecorded, onReportDeposit, promotingId, reportsForRow, onReviewReport }: {
  rows: OtherReceivableRow[];
  totalCount: number;
  canRecordPayment: boolean;
  onRecorded: () => void;
  onReportDeposit: (row: OtherReceivableRow) => void;
  /** id of the row currently being promoted to "sent" before its report dialog opens — see openReportForOtherRow. */
  promotingId: string | null;
  reportsForRow: (row: OtherReceivableRow) => PendingPaymentReport[];
  /** Open a report's review drawer on this page. */
  onReviewReport: (rep: PendingPaymentReport) => void;
}) {
  const [payRow, setPayRow] = useState<OtherReceivableRow | null>(null);
  const [remindingId, setRemindingId] = useState<string | null>(null);
  const [historyRow, setHistoryRow] = useState<OtherReceivableRow | null>(null);
  const [open, setOpen] = useState(true);

  const totals = useMemo(() => ({
    outstanding: rows.reduce((s, r) => s + r.balance_due, 0),
    overdue: rows.filter((r) => r.days_overdue !== null && r.days_overdue >= 0).length,
    stale: rows.filter((r) => r.is_stale).length,
  }), [rows]);

  async function sendReminderNow(r: OtherReceivableRow) {
    setRemindingId(r.id);
    try {
      const res = await fetch(`/api/accounting/receivables/${r.kind}/${r.id}/reminder`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not send the reminder");
      const ch = [data.data?.email_sent && "email", data.data?.whatsapp_sent && "WhatsApp"]
        .filter(Boolean).join(" + ");
      toast.success(`${data.data?.tone || "Reminder"} sent via ${ch}`);
      onRecorded();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send the reminder");
    } finally {
      setRemindingId(null);
    }
  }

  if (totalCount === 0) return null;

  return (
    <Card>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between gap-3 px-6 py-4 text-left hover:bg-gray-50/60 transition flex-wrap"
      >
        <div className="flex items-baseline gap-2 flex-wrap">
          <CardTitle className="text-base">Deposits &amp; ad-hoc invoices</CardTitle>
          <span className="text-sm text-muted-foreground">
            — {rows.length < totalCount ? `${rows.length} of ${totalCount}` : rows.length} · {formatCurrency(totals.outstanding)} outstanding, {totals.overdue} overdue
            {totals.stale > 0 && <>, {totals.stale} stale</>}
          </span>
        </div>
        <span className="text-xs font-medium text-muted-foreground shrink-0">{open ? "▲ Hide" : "▼ Show"}</span>
      </button>
      {open && (
      <CardContent className="p-0">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-xs uppercase text-gray-600 border-b">
              <tr>
                <th className="px-4 py-2 text-left">Reference</th>
                <th className="px-4 py-2 text-left">Customer</th>
                <th className="px-4 py-2 text-left">Due</th>
                <th className="px-4 py-2 text-right">Amount</th>
                <th className="px-4 py-2 text-left">Follow-up</th>
                <th className="px-4 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground">
                    No deposits or ad-hoc invoices match this filter.
                  </td>
                </tr>
              )}
              {rows.map((r) => {
                const style = OTHER_KIND_STYLE[r.kind];
                return (
                  <Fragment key={`${r.kind}-${r.id}-${r.part_id ?? ""}`}>
                  <tr className="border-b last:border-0 hover:bg-gray-50">
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        {r.href
                          ? <Link href={r.href} className="font-medium text-teal-700 hover:underline">{r.reference}</Link>
                          : <span className="font-medium">{r.reference}</span>}
                        {r.is_stale && (
                          <Badge className="bg-red-100 text-red-800 border-red-300" title="Overdue more than 90 days — review or cancel">
                            Stale
                          </Badge>
                        )}
                      </div>
                      <Badge variant="outline" className={`text-[10px] mt-1 ${style.cls}`}>{style.label}</Badge>
                      {r.part_label && <div className="mt-1 max-w-[16rem] whitespace-normal text-[11px] text-muted-foreground">{r.part_label}</div>}
                    </td>
                    <td className="px-4 py-3">{r.party_name}</td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div>{r.due_date ? formatDate(r.due_date) : "—"}</div>
                      <div className="mt-1">{daysOverdueBadge(r.days_overdue)}</div>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap font-semibold text-teal-700">
                      {formatCurrency(r.balance_due)}
                    </td>
                    <td className="px-4 py-3 text-xs whitespace-nowrap">
                      {!r.followup_enabled ? (
                        <span className="text-muted-foreground" title="Predates automated follow-up — chase manually">
                          Manual only
                        </span>
                      ) : r.reminder_count > 0 ? (
                        <span className="text-amber-700">{r.reminder_count} sent</span>
                      ) : (
                        <span className="text-muted-foreground">Not started</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="flex items-center gap-1 justify-end">
                        {canRecordPayment && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setPayRow(r)}
                            title="Record a payment received offline"
                          >
                            <IndianRupee className="h-3.5 w-3.5 mr-1" /> Record
                          </Button>
                        )}
                        {/*
                          Deposits, top-ups and ad-hoc invoices all report
                          the same way now — a top-up is just as much a
                          receivable as the deposit it tops up, and reports
                          straight against its own row like a deposit does.
                          An ad-hoc invoice here is normally still a draft
                          (see the AR duplication fix — a sent one lives in
                          the Detail view instead), so reporting one first
                          silently promotes it to "sent" — see
                          openReportForOtherRow.
                        */}
                        {(r.kind === "deposit" || r.kind === "topup" || r.kind === "adhoc_invoice") && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="border-teal-200 text-teal-700 hover:bg-teal-50"
                            onClick={() => onReportDeposit(r)}
                            disabled={promotingId === r.id}
                            title={
                              r.kind === "deposit"
                                ? "Customer says they've paid the deposit outside the CRM — tell accounts"
                                : r.kind === "topup"
                                  ? "Customer says they've paid this top-up outside the CRM — tell accounts"
                                  : "Customer says they've paid this invoice outside the CRM — tell accounts"
                            }
                          >
                            {promotingId === r.id
                              ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                              : <BadgeIndianRupee className="h-3.5 w-3.5 mr-1" />}
                            Report paid
                          </Button>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => sendReminderNow(r)}
                          disabled={remindingId === r.id}
                          title="Send the next reminder now (bypasses the 48h throttle)"
                        >
                          {remindingId === r.id
                            ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            : <Bell className="h-3.5 w-3.5" />}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setHistoryRow(r)}
                          title={r.kind === "deposit" ? "See every deposit request and reminder sent to the customer, with the full email" : "View reminder history"}
                        >
                          <History className="h-3.5 w-3.5" />
                          {r.kind === "deposit" && <span className="ml-1">What was sent</span>}
                        </Button>
                        {r.payment_link_url && (
                          <a
                            href={r.payment_link_url}
                            target="_blank"
                            rel="noreferrer"
                            className="p-1 text-muted-foreground hover:text-teal-700 inline-block"
                            title="Open payment link"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>
                    </td>
                  </tr>
                  {reportsForRow(r).length > 0 && (
                    <tr
                      className={
                        reportsForRow(r).some((x) => x.status === "reported")
                          ? "bg-amber-50/70"
                          : "bg-muted/40"
                      }
                    >
                      <td colSpan={6} className="px-4 py-2">
                        {reportsForRow(r).map((rep) => (
                          <ReportedPaymentLine key={rep.id} rep={rep} onOpen={onReviewReport} />
                        ))}
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardContent>
      )}

      {payRow && (
        <RecordOtherPaymentDialog
          row={payRow}
          onClose={() => setPayRow(null)}
          onDone={() => { setPayRow(null); onRecorded(); }}
        />
      )}
      {historyRow && (
        <OtherReminderHistoryDialog row={historyRow} onClose={() => setHistoryRow(null)} />
      )}
    </Card>
  );
}

interface ReminderSend {
  id: string;
  stage_index: number;
  stage_label: string;
  channel: string;
  recipient: string | null;
  status: string;
  error: string | null;
  delivery_note: string | null;
  triggered_by: string;
  created_at: string;
  triggered_by_name: string | null;
}

/** What has actually gone out to this customer, across cron and manual sends. */
function OtherReminderHistoryDialog({ row, onClose }: {
  row: OtherReceivableRow;
  onClose: () => void;
}) {
  const [items, setItems] = useState<ReminderSend[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // A deposit's history (request emails and reminders, with content) is loaded
    // by DepositRequestHistory instead.
    if (row.kind === "deposit") return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/accounting/receivables/${row.kind}/${row.id}/reminder`);
        const data = await res.json();
        if (!cancelled && res.ok) setItems(data.items || []);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [row.kind, row.id]);

  if (row.kind === "deposit") {
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>What was sent — {row.reference}</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            Every deposit request and reminder sent to {row.party_name}, newest first. Open one to see the email as the customer got it.
          </p>
          <DepositRequestHistory proposalId={row.id} refreshKey={row.id} variant="dialog" />
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>Reminder history — {row.reference}</DialogTitle>
        </DialogHeader>
        {loading ? (
          <div className="p-6 text-center text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin inline mr-2" /> Loading…
          </div>
        ) : items.length === 0 ? (
          <div className="p-6 text-center text-muted-foreground text-sm">
            Nothing sent yet for this receivable.
            {!row.followup_enabled && (
              <p className="mt-2 text-xs">
                Automated follow-up is off for this row — it predates the ladder. Use the
                bell to send one manually.
              </p>
            )}
          </div>
        ) : (
          <div className="max-h-[400px] overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-xs uppercase text-gray-600 border-b sticky top-0">
                <tr>
                  <th className="px-3 py-2 text-left">Sent</th>
                  <th className="px-3 py-2 text-left">Stage</th>
                  <th className="px-3 py-2 text-left">Channel</th>
                  <th className="px-3 py-2 text-left">Recipient</th>
                  <th className="px-3 py-2 text-left">Status</th>
                  <th className="px-3 py-2 text-left">By</th>
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr key={s.id} className="border-b last:border-0">
                    <td className="px-3 py-2 whitespace-nowrap">{formatDate(s.created_at)}</td>
                    <td className="px-3 py-2">{s.stage_label}</td>
                    <td className="px-3 py-2">{s.channel}</td>
                    <td className="px-3 py-2 text-xs break-all">{s.recipient || "—"}</td>
                    <td className="px-3 py-2">
                      <ReminderStatus status={s.status} error={s.error} note={s.delivery_note} />
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {s.triggered_by === "cron" ? "Automated" : (s.triggered_by_name || "Manual")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}


/**
 * Records an offline payment against a deposit, top-up or ad-hoc invoice.
 * Each kind already has its own settle endpoint with its own side effects
 * (deposit gates contract activation; a shortfall-linked top-up decrements
 * contracts.deposit_shortfall; a paid PI spawns a billing statement), so
 * this dispatches to those rather than writing any status directly.
 */
