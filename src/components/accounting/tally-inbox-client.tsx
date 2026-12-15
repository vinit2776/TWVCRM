"use client";

/**
 * Client worklist for /accounting/inbox.
 *
 * Fetches GET /api/accounting/inbox once on mount + on manual refresh.
 * Renders:
 *   - 4 stat cards (GST to issue / Payments to record / Discrepancies / Aging >48h)
 *   - Filter tabs (All open / GST / Payments / Discrepancies)
 *   - Worklist rows
 *
 * Upload form lives in PR #2c — rows here are read-only links to the
 * underlying statement detail page.
 */

import { Fragment, useEffect, useMemo, useState, useCallback, useRef, memo } from "react";
import { RefreshCw, Inbox as InboxIcon, AlertCircle, Clock, CheckCircle2, FileText, Send, Upload, ChevronDown, ChevronUp, Loader2, FileDown, FileCheck, Check, Search, X, Pencil, CalendarDays, IndianRupee, ImageIcon, History, MapPin, Receipt, Ban, RotateCcw } from "lucide-react";
import { QueryThreadPanel } from "@/components/queries/query-thread-panel";
import { InboxQueryButton } from "@/components/queries/inbox-query-button";
import { formatCurrency, formatDate, bookingWindowHours } from "@/lib/utils";
import { createClient } from "@/lib/supabase/client";
import { useCurrentUser } from "@/providers/current-user-provider";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { TDS_CLIENT_SECTIONS } from "@/lib/constants";
import {
  AGING_ESCALATE_HOURS,
  HANDOFF_STATE_LABELS,
  type BookingHandoffState,
  type BookingInboxRow,
  type HandoffBucket,
  type InboxResponse,
  type InboxRow,
  isRealCompanyName,
  accountsNoteFor,
  leadAddress,
  voBillParty,
} from "@/lib/tally-handoff";
import { TallyInboxUploadForm } from "./tally-inbox-upload-form";
import { BookingGstUploadForm } from "./booking-gst-upload-form";
import { groupInboxRows, cycleLabel, rowCycle, ONE_OFF_CYCLE, INBOX_GROUP_BY_OPTIONS, type InboxGroupBy } from "@/lib/inbox-grouping";
import { InvoiceReasonStamp } from "./invoice-reason-stamp";
import { invoiceReasonFor } from "@/lib/invoice-reason";
import { AccountsNote } from "./accounts-note";
import { InboxSendDialog } from "./inbox-send-dialog";
import type { CustomerEmailPreviewData } from "./customer-email-preview";
import { buildInboxSendEmail, gstInvoiceFilename } from "@/lib/gst-invoice-email";
import { StatementHistoryDialog } from "./statement-history-dialog";
import { BookingPaymentsToVerify } from "@/components/accounting/booking-payments-to-verify";
import { ToVerifyPanel } from "./to-verify-panel";
import { ReportedPaymentSheet } from "@/components/queries/reported-payment-sheet";
import { paymentModeLabel as reportedModeLabel } from "@/components/billing/payment-collected-panel";
import { PaymentDateFields } from "@/components/billing/payment-date-fields";
import { todayIst } from "@/lib/payment-dates";
import { canReviewPaymentReport } from "@/lib/queries/payment-reports";
import { StatementPaymentPanel, paymentModeLabel } from "@/components/billing/payment-collected-panel";
import { DepositGuardWarning, DepositOverrideField, looksLikeDepositAdjustment } from "@/components/billing/deposit-guard-notice";
import { DEPOSIT_OVERRIDE_MIN_REASON_LENGTH } from "@/lib/deposit-payment-guard";
import { CreditNoteUploadDialog } from "@/components/billing/credit-note-upload-dialog";
import { ActionFacts, ActionTip, SizeDot } from "@/components/click-confidence/action-tip";
import { useActionCheck } from "@/components/click-confidence/action-check";
import { ActionReceipt, type ReceiptNext } from "@/components/click-confidence/action-receipt";
import { TALLY_INBOX_ACTIONS as A } from "@/lib/click-confidence/tally-inbox-actions";

type FilterTab = "all" | "cancellations" | "gst_to_issue" | "payment_to_record" | "to_verify" | "discrepancy" | "closed";

// Success confirmation shown in place of a row once an action closes it out —
// the row itself drops out of the "open" list on the next reload, so without
// this the user has no way to tell whether the last click actually worked.
type CompletionInfo = {
  id: string;
  kind: "statement" | "booking";
  partyName: string;
  identifierLabel: string;
  amount: number;
  invoiceNumber: string | null;
  emailedTo: string | null;
  action: "invoice_sent" | "marked_complete" | "payment_recorded" | "deposit_requested" | "resent" | "reopened";
  /** Statement already paid when the invoice went out (PI flow). */
  paid?: boolean;
  /** What is still owed after a payment was recorded. */
  balanceLeft?: number;
};

const FILTER_TABS: { key: FilterTab; label: string }[] = [
  { key: "all", label: "All open" },
  { key: "cancellations", label: "Cancellations" },
  { key: "gst_to_issue", label: "GST to issue" },
  { key: "payment_to_record", label: "Payments" },
  { key: "to_verify", label: "To verify" },
  { key: "discrepancy", label: "Discrepancies" },
  { key: "closed", label: "Closed" },
];

function partyDisplay(row: InboxRow): string {
  const lead = row.contract?.lead ?? row.proposal?.lead ?? row.invoice?.lead;
  if (lead) {
    if (isRealCompanyName(lead.company)) return lead.company;
    const name = [lead.first_name, lead.last_name].filter(Boolean).join(" ");
    return name || lead.email || "(unnamed)";
  }
  // VO statements carry no lead. The buyer is whoever the case's bill_to
  // names (the aggregator, for partner-billed cases) — not automatically the
  // end client, whose name never reaches the invoice in that case.
  const voParty = voBillParty(row);
  if (voParty) return voParty.name || "(unnamed)";
  return "(unknown party)";
}

function bucketBadgeClass(bucket: HandoffBucket, hasDiscrepancy: boolean): string {
  if (hasDiscrepancy) return "bg-red-50 text-red-900 border-red-200";
  switch (bucket) {
    case "gst_to_issue":
      return "bg-blue-50 text-blue-900 border-blue-200";
    case "payment_to_record":
      return "bg-green-50 text-green-900 border-green-200";
    case "in_flight":
      return "bg-amber-50 text-amber-900 border-amber-200";
    default:
      return "bg-muted text-muted-foreground border-muted-foreground/20";
  }
}

function bucketLabel(bucket: HandoffBucket): string {
  switch (bucket) {
    case "gst_to_issue": return "GST to issue";
    case "payment_to_record": return "Record receipt";
    case "discrepancy": return "Mismatch";
    case "in_flight": return "In flight";
    default: return bucket;
  }
}

/** The step an in-flight invoice is waiting on, so accounts can tell "my move" from "customer's move". */
function statusLabel(row: InboxRow): string {
  if (row.bucket === "in_flight" && !row.has_discrepancy) {
    switch (row.handoff_state) {
      case "ready_to_send": return "Ready to send";
      case "gst_sent_awaiting_payment":
      case "pi_awaiting_payment": return "Awaiting payment";
      case "gst_sent": return "Mark as done";
      case "name_check_pending": return "Name check";
    }
  }
  return bucketLabel(row.bucket);
}

function paymentStatusBadge(status: string): { label: string; cls: string } {
  switch (status) {
    case "paid":
      return { label: "Paid", cls: "bg-green-50 text-green-800 border-green-200" };
    case "partially_paid":
      return { label: "Partially paid", cls: "bg-amber-50 text-amber-800 border-amber-200" };
    case "unpaid":
      return { label: "Unpaid", cls: "bg-muted/60 text-muted-foreground border-transparent" };
    default:
      return { label: status, cls: "bg-muted/60 text-muted-foreground border-transparent" };
  }
}

/**
 * "All open" groups rows by the action a user would actually click next,
 * instead of raw last-updated order. One group per action button already
 * on the row (canUpload / canSend / canRecordPayment / canMarkAccounted),
 * plus discrepancies pulled to the top since those block everything else.
 * Mirrors INBOX_ACTIONABLE_STATES — every open row belongs to exactly one
 * group (discrepancy overrides state).
 */
type ActionGroupKey = "cancel_credit_note" | "discrepancy" | "upload_gst" | "send_to_customer" | "record_payment" | "mark_accounted";

const ACTION_GROUPS: { key: ActionGroupKey; title: string; caption: string; wrapCls: string; headCls: string }[] = [
  {
    key: "cancel_credit_note",
    title: "Cancellations — upload credit note",
    caption: "An admin or manager asked to cancel these GST invoices. Issue the credit note in Tally and upload it here.",
    wrapCls: "bg-red-50 border-red-400",
    headCls: "bg-red-800",
  },
  {
    key: "discrepancy",
    title: "Discrepancies to resolve",
    caption: "Amount, name, or GST number doesn't match what Tally expects. Always cleared first.",
    wrapCls: "bg-red-50 border-red-300",
    headCls: "bg-red-700",
  },
  {
    key: "upload_gst",
    title: "Upload GST invoice",
    caption: "Payment's in, or GST was requested direct — issue the invoice in Tally and upload it here.",
    wrapCls: "bg-blue-50 border-blue-300",
    headCls: "bg-blue-700",
  },
  {
    key: "send_to_customer",
    title: "Send to customer",
    caption: "GST invoice is uploaded and name-matched — one click sends it on.",
    wrapCls: "bg-violet-50 border-violet-300",
    headCls: "bg-violet-700",
  },
  {
    key: "record_payment",
    title: "Record payment",
    caption: "Customer already has the invoice. Bank statement in hand? Log it here.",
    wrapCls: "bg-amber-50 border-amber-300",
    headCls: "bg-amber-700",
  },
  {
    key: "mark_accounted",
    title: "Mark as accounted",
    caption: "GST already sent and payment already collected via the PI — just needs closing out.",
    wrapCls: "bg-green-50 border-green-300",
    headCls: "bg-green-700",
  },
];

function getRowActionGroup(row: InboxRow): ActionGroupKey {
  if (row.cancellation_requested_at) return "cancel_credit_note";
  if (row.has_discrepancy) return "discrepancy";
  switch (row.handoff_state) {
    case "pi_paid_awaiting_gst":
    case "direct_gst_requested":
      return "upload_gst";
    case "ready_to_send":
      return "send_to_customer";
    case "gst_sent_awaiting_payment":
    case "paid_awaiting_receipt_record":
      return "record_payment";
    case "gst_sent":
      return "mark_accounted";
    default:
      return "upload_gst";
  }
}

function timeAgo(iso: string | null): string {
  if (!iso) return "—";
  const diffMs = Date.now() - Date.parse(iso);
  if (diffMs < 0) return "just now";
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function TallyInboxClient() {
  const { user } = useCurrentUser();
  const currentUserRole = user?.role ?? "";
  const [data, setData] = useState<InboxResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<FilterTab>("all");
  // Open payment reports waiting on a bank check. Only meaningful (and only
  // shown) for the roles that can settle them — see canReviewPaymentReport.
  const canVerifyPayments = canReviewPaymentReport(currentUserRole);
  const [reportsToVerify, setReportsToVerify] = useState<number | null>(null);
  const [bookingPaymentsToVerify, setBookingPaymentsToVerify] = useState(0);
  // Open reports that hang off a booking (a subset of reportsToVerify).
  const [bookingReportsToVerify, setBookingReportsToVerify] = useState(0);
  const loadToVerifyCount = useCallback(async () => {
    try {
      const [res, bookingRes] = await Promise.all([
        fetch("/api/queries?stats=true", { cache: "no-store" }),
        fetch("/api/accounting/booking-payments-pending", { cache: "no-store" }),
      ]);
      if (!res.ok) return;
      const json = (await res.json()) as { stats?: { to_verify?: number; to_verify_bookings?: number } };
      const bookingJson = bookingRes.ok ? ((await bookingRes.json()) as { items?: unknown[] }) : null;
      setReportsToVerify(json.stats?.to_verify ?? 0);
      setBookingReportsToVerify(json.stats?.to_verify_bookings ?? 0);
      setBookingPaymentsToVerify(bookingJson?.items?.length ?? 0);
    } catch {
      // The tab simply shows no count.
    }
  }, []);
  useEffect(() => {
    if (canVerifyPayments) void loadToVerifyCount();
  }, [canVerifyPayments, loadToVerifyCount]);
  // Primary split — rental/contract statements vs walk-in booking GST tasks.
  // These are backed by entirely different tables (billing_statements vs
  // booking_gst_tasks) and were previously stacked in one unlabeled list.
  const [activeType, setActiveType] = useState<"contracts" | "bookings">("contracts");
  // Booking payments only make sense under Bookings; the rest are contract-side.
  const toVerifyCount =
    reportsToVerify === null
      ? null
      : reportsToVerify + (activeType === "bookings" ? bookingPaymentsToVerify : 0);
  const [searchInput, setSearchInput] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  // Statement row state
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [sentConfirmedId, setSentConfirmedId] = useState<string | null>(null);
  // Booking row state
  const [expandedBookingId, setExpandedBookingId] = useState<string | null>(null);
  const [sendingBookingId, setSendingBookingId] = useState<string | null>(null);
  const [closingBookingId, setClosingBookingId] = useState<string | null>(null);
  const [resendingBookingId, setResendingBookingId] = useState<string | null>(null);
  const [sentConfirmedBookingId, setSentConfirmedBookingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [closedPage, setClosedPage] = useState(1);
  // "All open" action-group collapse state, keyed by ActionGroupKey. Only
  // set when a user explicitly toggles a group — undefined falls back to
  // "open if non-empty" in the render, so newly-populated groups (e.g. a
  // discrepancy appearing) open on their own without clobbering a group the
  // user deliberately collapsed.
  const [groupOverrides, setGroupOverrides] = useState<Record<string, boolean>>({});
  // How the open list is grouped. Remembered per browser; "action" is the default.
  const [groupBy, setGroupByState] = useState<InboxGroupBy>("action");
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("tallyInbox.groupBy");
      if (saved === "customer" || saved === "cycle" || saved === "none") setGroupByState(saved);
    } catch { /* storage unavailable: keep the default */ }
  }, []);
  const setGroupBy = useCallback((g: InboxGroupBy) => {
    setGroupByState(g);
    try { window.localStorage.setItem("tallyInbox.groupBy", g); } catch { /* not remembered */ }
  }, []);
  // Click a cycle pill or a customer name to narrow the list to it.
  const [focusCycle, setFocusCycle] = useState<string | null>(null);
  const [focusCustomer, setFocusCustomer] = useState<string | null>(null);
  // Completion confirmations — kept visible until the user dismisses them,
  // even after the underlying row drops out of the "open" list.
  const [completions, setCompletions] = useState<CompletionInfo[]>([]);
  const pushCompletion = useCallback((c: CompletionInfo) => {
    setCompletions((prev) => [c, ...prev.filter((x) => x.id !== c.id)]);
  }, []);
  const dismissCompletion = useCallback((id: string) => {
    setCompletions((prev) => prev.filter((x) => x.id !== id));
  }, []);
  // Check box before amber/red clicks (click-confidence step 1).
  const { confirm: confirmClick, dialog: checkDialog } = useActionCheck();
  // History dialog (timeline + communications) — shared across open/closed rows.
  const [historyRow, setHistoryRow] = useState<{ id: string; statement_number: string | null } | null>(null);
  // Pre-send dialog
  const [sendDialogOpen, setSendDialogOpen] = useState(false);
  const [pendingSend, setPendingSend] = useState<{ type: "statement"; id: string; recipients: string[]; preview: Omit<CustomerEmailPreviewData, "to"> } | { type: "booking"; id: string; recipients: string[] } | null>(null);
  // Record Payment dialog state
  const [payRow, setPayRow] = useState<{ id: string; statement_number: string | null; balance_due: number } | null>(null);
  const [payAmount, setPayAmount] = useState("");
  const [payDate, setPayDate] = useState("");
  const [payMode, setPayMode] = useState("bank_transfer");
  const [payRef, setPayRef] = useState("");
  const [payNotes, setPayNotes] = useState("");
  const [paySubmitting, setPaySubmitting] = useState(false);
  // TDS deduction on this payment (declared explicitly, never inferred) —
  // mirrors the AR Receivables Record Payment dialog (billing/page.tsx).
  const [payTdsEnabled, setPayTdsEnabled] = useState(false);
  const [payTdsSection, setPayTdsSection] = useState("194I");
  const [payTdsAmount, setPayTdsAmount] = useState("");
  // Adjustment against deposit — same split-payment behavior as the shared
  // AR/Billing Record Payment dialog (record-payment-dialog.tsx).
  const [payDepositAvailable, setPayDepositAvailable] = useState<number | null>(null);
  const [payNotifyCustomer, setPayNotifyCustomer] = useState(false);
  const [payRemainderMode, setPayRemainderMode] = useState("bank_transfer");
  const [payRemainderRef, setPayRemainderRef] = useState("");
  // Set when the server refuses a payment that looks like a deposit adjustment.
  const [payGuardMessage, setPayGuardMessage] = useState<string | null>(null);
  const [payOverrideConfirmed, setPayOverrideConfirmed] = useState(false);
  const [payOverrideReason, setPayOverrideReason] = useState("");

  // Auto-expand the first pi_paid_awaiting_gst row on initial load so accounts
  // can see the upload form without an extra click.
  const hasAutoExpanded = useRef(false);
  useEffect(() => {
    if (hasAutoExpanded.current || !data) return;
    const first = data.rows.find((r) => r.handoff_state === "pi_paid_awaiting_gst");
    if (first) {
      setExpandedId(first.statement_id);
      hasAutoExpanded.current = true;
    }
  }, [data]);

  const load = useCallback(async (opts?: { tab?: FilterTab; q?: string; page?: number }) => {
    setLoading(true);
    setError(null);
    try {
      const activeTab = opts?.tab ?? tab;
      const apiTab = activeTab === "closed" ? "closed" : "open";
      const params = new URLSearchParams({ tab: apiTab });
      const qTerm = opts?.q ?? searchTerm;
      if (qTerm) params.set("q", qTerm);
      if (apiTab === "closed") params.set("page", String(opts?.page ?? closedPage));
      const res = await fetch(`/api/accounting/inbox?${params}`, { cache: "no-store" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const json = (await res.json()) as InboxResponse;
      setData(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load inbox");
    } finally {
      setLoading(false);
    }
  }, [tab, searchTerm, closedPage]);

  // Re-fetch and patch a single statement instead of the whole list after a
  // row-level mutation (upload / send / record payment / close / GSTIN
  // save). The full inbox query joins across 5 owner types plus a 6-query
  // fan-out — doing that for every click when only one row actually changed
  // is what made the page feel slower with each successive action. The
  // ?id= mode is the same query scoped to one row, so it's cheap.
  // contractStats/visibleRows/groupedRows are memoized off `data`, so
  // patching data.rows here is enough for the whole UI to catch up —
  // nothing downstream needs to change.
  const refreshRow = useCallback(async (statementId: string) => {
    try {
      const res = await fetch(`/api/accounting/inbox?id=${encodeURIComponent(statementId)}`, { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as InboxResponse;
      const fresh = json.rows[0] as InboxRow | undefined;
      setData((prev) => {
        if (!prev) return prev;
        // Which tab we're viewing determines whether a state change should
        // make the row appear or disappear from the current list — e.g.
        // "mark accounted" should drop the row off "All open" immediately,
        // but a resend on the Closed tab should keep it right where it is.
        const isClosedTab = tab === "closed";
        const belongsHere = !!fresh && (isClosedTab
          ? (fresh.handoff_state === "complete" || fresh.is_voided)
          : (fresh.handoff_state !== "complete" && !fresh.is_voided));
        const idx = prev.rows.findIndex((r) => r.statement_id === statementId);
        let rows: InboxRow[];
        if (!belongsHere) {
          rows = idx === -1 ? prev.rows : prev.rows.filter((r) => r.statement_id !== statementId);
        } else if (idx === -1) {
          rows = [...prev.rows, fresh as InboxRow];
        } else {
          rows = prev.rows.map((r, i) => (i === idx ? (fresh as InboxRow) : r));
        }
        return rows === prev.rows ? prev : { ...prev, rows };
      });
    } catch {
      // Silent — worst case the row looks stale until the next natural
      // reload or manual Refresh click, which beats failing the action
      // that already succeeded server-side.
    }
  }, [tab]);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Refetch when tab or search term changes. A new search starts the Closed
  // list back at page 1 (results are paged after the search).
  useEffect(() => {
    setClosedPage(1);
    void load({ page: 1 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, searchTerm]);

  // Debounce typed search input → searchTerm
  useEffect(() => {
    const handle = setTimeout(() => setSearchTerm(searchInput), 300);
    return () => clearTimeout(handle);
  }, [searchInput]);

  // Honor ?focus=<statement_id> from the URL — used by deep links from
  // other surfaces (View in Tally Inbox button on contract / billing
  // dialog). Scrolls the row into view + briefly highlights it; does NOT
  // auto-expand the upload form (per design Decision #1).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const focusId = new URLSearchParams(window.location.search).get("focus");
    if (!focusId) return;
    // Wait a tick for rows to render after the initial fetch
    const handle = setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`[data-statement-id="${CSS.escape(focusId)}"]`);
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("ring-2", "ring-blue-400", "ring-offset-2", "transition-shadow");
      setTimeout(() => el.classList.remove("ring-2", "ring-blue-400", "ring-offset-2"), 2400);
    }, 400);
    return () => clearTimeout(handle);
  }, [data]);

  // Honor ?open=<statement_id | booking task_id> — used by the role dashboards
  // so "Handle" lands on the exact item, expanded and scrolled into view.
  // Runs once per page load: after that the user is driving, and a later
  // refresh of `data` must not re-open a row they closed.
  const handledOpenParam = useRef(false);
  const [openNotice, setOpenNotice] = useState<string | null>(null);
  // "Go to the row" on a receipt. The row may be on another tab or filtered out.
  const goToRow = useCallback((id: string) => {
    const el = document.querySelector<HTMLElement>(`[data-statement-id="${CSS.escape(id)}"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    setOpenNotice("That row isn't in the list you're looking at. Clear the search or open the All open tab to find it.");
  }, []);
  useEffect(() => {
    if (handledOpenParam.current || !data || loading) return;
    const openId = new URLSearchParams(window.location.search).get("open");
    if (!openId) return;
    handledOpenParam.current = true;
    // Stops the first-awaiting-GST auto-expand above from replacing the row we were asked for.
    hasAutoExpanded.current = true;
    if (data.rows.some((r) => r.statement_id === openId)) {
      setActiveType("contracts");
      setExpandedId(openId);
    } else if (data.booking_rows?.some((r) => r.task_id === openId)) {
      setActiveType("bookings");
      setExpandedBookingId(openId);
    } else {
      // Only the open list is loaded here, so a missing id usually means it was
      // handled since the dashboard was drawn — say so rather than show nothing.
      setOpenNotice("That item is no longer in the open list. It may already have been handled.");
      return;
    }
    // No cleanup on purpose: this runs once, and a data refresh re-running the
    // effect would cancel the scroll without ever scheduling it again.
    setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`[data-statement-id="${CSS.escape(openId)}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 400);
  }, [data, loading]);

  const handleSend = useCallback((statementId: string, row: InboxRow) => {
    const lead = row.contract?.lead ?? row.proposal?.lead ?? row.invoice?.lead;
    const recipients = Array.from(new Set([
      lead?.email ?? voBillParty(row)?.email,
      ...(lead?.billing_emails ?? []),
    ].filter((e): e is string => !!e)));
    const isReceipt = row.payment_status === "paid";
    const invoiceNumber = row.latest_upload?.tally_invoice_number ?? "";
    const { subject, html } = buildInboxSendEmail({
      partyName: (lead && isRealCompanyName(lead.company) ? lead.company : null)
        || [lead?.first_name, lead?.last_name].filter(Boolean).join(" ")
        || voBillParty(row)?.name || "Customer",
      invoiceNumber,
      totalDisplay: formatCurrency(row.statement_total_amount),
      contractNumber: row.contract?.contract_number ?? row.proposal?.proposal_number ?? row.invoice?.invoice_number ?? "",
      isReceipt,
      payLinkUrl: isReceipt ? null : "[payment link created when sent]",
    });
    setPendingSend({
      type: "statement", id: statementId, recipients,
      preview: {
        subject, html,
        attachmentName: gstInvoiceFilename(invoiceNumber || "invoice"),
        note: isReceipt ? undefined : "The payment link is created (or the existing one reused) when the email is sent.",
      },
    });
    setSendDialogOpen(true);
  }, []);

  const handleSendConfirm = useCallback(async (extraRecipients: string[]) => {
    if (!pendingSend) return;
    const { type, id } = pendingSend;
    if (type === "statement") setSendingId(id);
    else setSendingBookingId(id);
    setActionError(null);
    setSendDialogOpen(false);
    try {
      const url = type === "statement"
        ? `/api/billing-statements/${id}/inbox-send`
        : `/api/booking-gst-tasks/${id}/inbox-send`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ extra_recipients: extraRecipients }),
      });
      const body = await res.json().catch(() => ({} as { error?: string; emailed_to?: string }));
      if (!res.ok) {
        throw new Error((body as { error?: string }).error || `HTTP ${res.status}`);
      }
      if (type === "statement") {
        const row = data?.rows.find((r) => r.statement_id === id);
        if (row) {
          pushCompletion({
            id,
            kind: "statement",
            partyName: partyDisplay(row),
            identifierLabel: row.statement_number ?? "—",
            amount: row.statement_total_amount,
            invoiceNumber: row.latest_upload?.tally_invoice_number ?? null,
            emailedTo: (body as { emailed_to?: string }).emailed_to ?? row.contract?.lead?.email ?? row.proposal?.lead?.email ?? row.invoice?.lead?.email ?? null,
            action: "invoice_sent",
            paid: row.payment_status === "paid",
          });
        }
      } else {
        const row = data?.booking_rows?.find((r) => r.task_id === id);
        if (row) {
          pushCompletion({
            id,
            kind: "booking",
            partyName: row.customer_name ?? row.customer_email ?? "(walk-in)",
            identifierLabel: row.booking_number ?? "—",
            amount: row.statement_total_amount,
            invoiceNumber: row.latest_upload?.tally_invoice_number ?? null,
            emailedTo: (body as { emailed_to?: string }).emailed_to ?? row.customer_email ?? null,
            action: "invoice_sent",
          });
        }
      }
      if (type === "statement") await refreshRow(id);
      else await load();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Send failed");
    } finally {
      setSendingId(null);
      setSendingBookingId(null);
      setPendingSend(null);
    }
  }, [pendingSend, load, refreshRow, data, pushCompletion]);

  const handleUploaded = useCallback(async (statementId: string) => {
    setExpandedId(null);
    await refreshRow(statementId);
  }, [refreshRow]);

  const handleBookingUploaded = useCallback(async (
    row: BookingInboxRow,
    info: { invoiceNumber: string; amount: number; emailedTo: string | null },
  ) => {
    setExpandedBookingId(null);
    pushCompletion({
      id: row.task_id,
      kind: "booking",
      partyName: row.customer_name ?? row.customer_email ?? "(walk-in)",
      identifierLabel: row.booking_number ?? "—",
      amount: info.amount,
      invoiceNumber: info.invoiceNumber,
      emailedTo: info.emailedTo,
      action: info.emailedTo ? "invoice_sent" : "marked_complete",
    });
    await load();
  }, [load, pushCompletion]);

  const handleClose = useCallback(async (statementId: string) => {
    setClosingId(statementId);
    setActionError(null);
    try {
      const res = await fetch(`/api/billing-statements/${statementId}/inbox-complete`, { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const row = data?.rows.find((r) => r.statement_id === statementId);
      if (row) {
        pushCompletion({
          id: statementId,
          kind: "statement",
          partyName: partyDisplay(row),
          identifierLabel: row.statement_number ?? "—",
          amount: row.statement_total_amount,
          invoiceNumber: row.latest_upload?.tally_invoice_number ?? null,
          emailedTo: null,
          action: "marked_complete",
        });
      }
      await load();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Close failed");
    } finally {
      setClosingId(null);
    }
  }, [load, data, pushCompletion]);

  const handleResend = useCallback(async (statementId: string) => {
    setResendingId(statementId);
    setActionError(null);
    setSentConfirmedId(null);
    try {
      const res = await fetch(`/api/billing-statements/${statementId}/resend-gst-invoice`, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setSentConfirmedId(statementId);
      const row = data?.rows.find((r) => r.statement_id === statementId);
      if (row) {
        pushCompletion({
          id: statementId,
          kind: "statement",
          partyName: partyDisplay(row),
          identifierLabel: row.statement_number ?? "—",
          amount: row.statement_total_amount,
          invoiceNumber: row.latest_upload?.tally_invoice_number ?? null,
          emailedTo: (body as { emailed_to?: string }).emailed_to ?? null,
          action: "resent",
        });
      }
      await refreshRow(statementId);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Resend failed");
    } finally {
      setResendingId(null);
    }
  }, [refreshRow, data, pushCompletion]);

  const handleReopen = useCallback(async (statementId: string) => {
    setClosingId(statementId);
    setActionError(null);
    try {
      const res = await fetch(`/api/billing-statements/${statementId}/inbox-reopen`, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      const row = data?.rows.find((r) => r.statement_id === statementId);
      if (row) {
        pushCompletion({
          id: statementId,
          kind: "statement",
          partyName: partyDisplay(row),
          identifierLabel: row.statement_number ?? "—",
          amount: row.statement_total_amount,
          invoiceNumber: row.latest_upload?.tally_invoice_number ?? null,
          emailedTo: null,
          action: "reopened",
        });
      }
      await load();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Reopen failed");
    } finally {
      setClosingId(null);
    }
  }, [load, data, pushCompletion]);

  /** One line naming the row, for the check box. */
  const rowSubject = useCallback((row: InboxRow) => [
    row.statement_number,
    partyDisplay(row),
    formatCurrency(row.statement_total_amount),
    row.latest_upload?.tally_invoice_number ? `invoice ${row.latest_upload.tally_invoice_number}` : null,
  ].filter(Boolean).join(" · "), []);

  const openPayDialog = useCallback((row: InboxRow) => {
    const balance = Math.max(0, row.statement_total_amount - (row.total_paid ?? 0));
    setPayRow({ id: row.statement_id, statement_number: row.statement_number, balance_due: balance });
    setPayAmount(String(balance));
    setPayDate(todayIst());
    setPayMode("bank_transfer");
    setPayRef("");
    setPayNotes("");
    setPayTdsEnabled(false);
    setPayTdsSection("194I");
    setPayTdsAmount("");
    setPayNotifyCustomer(false);
    setPayRemainderMode("bank_transfer");
    setPayRemainderRef("");
    setPayDepositAvailable(null);
    setPayGuardMessage(null);
    setPayOverrideConfirmed(false);
    setPayOverrideReason("");
    fetch(`/api/billing-statements/${row.statement_id}/deposit-balance`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => setPayDepositAvailable(json?.data?.available ?? 0))
      .catch(() => setPayDepositAvailable(0));
  }, []);

  const isPayDepositMode = payMode === "deposit_adjustment";
  const payRequestedAmount = parseFloat(payAmount || "0");
  const payDepositLeg = isPayDepositMode ? Math.min(payRequestedAmount, payDepositAvailable ?? 0) : 0;
  const payRemainderLeg = isPayDepositMode ? Math.max(0, payRequestedAmount - (payDepositAvailable ?? 0)) : 0;

  const submitPayment = useCallback(async () => {
    if (!payRow) return;

    if (isPayDepositMode) {
      if (payDepositLeg <= 0) { setActionError("Enter a valid amount"); return; }
      if (payRemainderLeg > 0 && !payRemainderMode) { setActionError("Select a payment mode for the remainder"); return; }
      setPaySubmitting(true);
      setActionError(null);
      try {
        const depositRes = await fetch(`/api/billing-statements/${payRow.id}/deposit-adjustment`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ amount: payDepositLeg, notify_customer: payNotifyCustomer }),
        });
        const depositJson = await depositRes.json();
        if (!depositRes.ok) throw new Error(depositJson.error || "Failed to submit deposit adjustment request");

        if (payRemainderLeg > 0) {
          const remainderRes = await fetch(`/api/billing-statements/${payRow.id}/payment`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              amount: payRemainderLeg,
              payment_date: payDate,
              payment_mode: payRemainderMode,
              payment_reference: payRemainderRef || null,
              notes: payNotes || null,
            }),
          });
          if (!remainderRes.ok) {
            const remainderJson = await remainderRes.json().catch(() => ({}));
            setActionError(
              `Deposit adjustment of ${formatCurrency(payDepositLeg)} submitted for approval, but recording the ` +
              `${formatCurrency(payRemainderLeg)} remainder failed: ${remainderJson.error || "unknown error"}. Record it separately.`
            );
            setPayRow(null);
            await refreshRow(payRow.id);
            return;
          }
        }
        const depRow = data?.rows.find((r) => r.statement_id === payRow.id);
        if (depRow) {
          pushCompletion({
            id: payRow.id,
            kind: "statement",
            partyName: partyDisplay(depRow),
            identifierLabel: payRow.statement_number ?? "—",
            amount: payDepositLeg,
            invoiceNumber: depRow.latest_upload?.tally_invoice_number ?? null,
            emailedTo: null,
            action: "deposit_requested",
          });
        }
        setPayRow(null);
        await refreshRow(payRow.id);
      } catch (e) {
        setActionError(e instanceof Error ? e.message : "Failed to submit deposit adjustment");
      } finally {
        setPaySubmitting(false);
      }
      return;
    }

    const amt = parseFloat(payAmount);
    if (!amt || amt <= 0) { setActionError("Enter a valid amount"); return; }
    const tdsAmt = payTdsEnabled ? Math.max(0, Number(payTdsAmount) || 0) : 0;
    if (payTdsEnabled && tdsAmt <= 0) { setActionError("Enter the TDS amount deducted by the client"); return; }
    if (payTdsEnabled && !payTdsSection) { setActionError("Select the TDS section"); return; }
    setPaySubmitting(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/billing-statements/${payRow.id}/payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: amt,
          payment_date: payDate,
          payment_mode: payMode,
          payment_reference: payRef || null,
          notes: payNotes || null,
          tds_amount: tdsAmt,
          tds_section: payTdsEnabled ? payTdsSection : null,
          deposit_override_reason: payOverrideConfirmed ? payOverrideReason.trim() : undefined,
        }),
      });
      const json = await res.json();
      if (res.status === 409 && json.code === "DEPOSIT_AVAILABLE") {
        setPayGuardMessage(json.error);
        return;
      }
      if (!res.ok) throw new Error(json.error || "Failed");
      const paidRow = data?.rows.find((r) => r.statement_id === payRow.id);
      if (paidRow) {
        const left = Math.max(0, payRow.balance_due - amt - tdsAmt);
        pushCompletion({
          id: payRow.id,
          kind: "statement",
          partyName: partyDisplay(paidRow),
          identifierLabel: payRow.statement_number ?? "—",
          amount: amt,
          invoiceNumber: paidRow.latest_upload?.tally_invoice_number ?? null,
          emailedTo: null,
          action: "payment_recorded",
          balanceLeft: left < 1 ? 0 : left,
        });
      }
      setPayRow(null);
      await refreshRow(payRow.id);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed to record payment");
    } finally {
      setPaySubmitting(false);
    }
  }, [payRow, payAmount, payDate, payMode, payRef, payNotes, payTdsEnabled, payTdsSection, payTdsAmount, refreshRow, payOverrideConfirmed, payOverrideReason, isPayDepositMode, payDepositLeg, payRemainderLeg, payRemainderMode, payRemainderRef, payNotifyCustomer, data, pushCompletion]);

  const handleAccounted = useCallback(async (statementId: string) => {
    setClosingId(statementId);
    setActionError(null);
    try {
      const res = await fetch(`/api/billing-statements/${statementId}/inbox-complete`, { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const row = data?.rows.find((r) => r.statement_id === statementId);
      if (row) {
        pushCompletion({
          id: statementId,
          kind: "statement",
          partyName: partyDisplay(row),
          identifierLabel: row.statement_number ?? "—",
          amount: row.statement_total_amount,
          invoiceNumber: row.latest_upload?.tally_invoice_number ?? null,
          emailedTo: null,
          action: "marked_complete",
        });
      }
      await refreshRow(statementId);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Failed");
    } finally {
      setClosingId(null);
    }
  }, [refreshRow, data, pushCompletion]);

  const handleBookingSend = useCallback((taskId: string, row: BookingInboxRow) => {
    const recipients = Array.from(new Set([
      row.customer_email,
      ...(row.lead_billing_emails ?? []),
    ].filter((e): e is string => !!e)));
    setPendingSend({ type: "booking", id: taskId, recipients });
    setSendDialogOpen(true);
  }, []);

  const handleBookingClose = useCallback(async (taskId: string) => {
    setClosingBookingId(taskId);
    setActionError(null);
    try {
      const res = await fetch(`/api/booking-gst-tasks/${taskId}/inbox-complete`, { method: "POST" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const row = data?.booking_rows?.find((r) => r.task_id === taskId);
      if (row) {
        pushCompletion({
          id: taskId,
          kind: "booking",
          partyName: row.customer_name ?? row.customer_email ?? "(walk-in)",
          identifierLabel: row.booking_number ?? "—",
          amount: row.statement_total_amount,
          invoiceNumber: row.latest_upload?.tally_invoice_number ?? null,
          emailedTo: null,
          action: "marked_complete",
        });
      }
      await load();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Close failed");
    } finally {
      setClosingBookingId(null);
    }
  }, [load, data, pushCompletion]);

  const handleBookingResend = useCallback(async (taskId: string) => {
    setResendingBookingId(taskId);
    setActionError(null);
    setSentConfirmedBookingId(null);
    try {
      const res = await fetch(`/api/booking-gst-tasks/${taskId}/inbox-send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resend: true }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      setSentConfirmedBookingId(taskId);
      await load();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Resend failed");
    } finally {
      setResendingBookingId(null);
    }
  }, [load]);

  // Per-type stats — data.rows / data.booking_rows already come scoped to the
  // open/closed apiTab, so these are computed client-side (mirrors the
  // combined reduce the API does server-side for data.stats).
  const contractStats = useMemo(() => {
    const list = data?.rows ?? [];
    return list.reduce(
      (acc, r) => {
        acc.total_open += 1;
        // A pending cancellation is its own task; don't also count it as a
        // payment/GST/discrepancy item.
        if (r.cancellation_requested_at) acc.cancellations += 1;
        else if (r.has_discrepancy) acc.discrepancies += 1;
        else if (r.bucket === "gst_to_issue") acc.gst_to_issue += 1;
        else if (r.bucket === "payment_to_record") acc.payments_to_record += 1;
        if (r.aging_hours >= AGING_ESCALATE_HOURS) acc.aging_over_48h += 1;
        return acc;
      },
      { gst_to_issue: 0, payments_to_record: 0, discrepancies: 0, aging_over_48h: 0, total_open: 0, cancellations: 0 },
    );
  }, [data]);

  const bookingStats = useMemo(() => {
    const list = (data?.booking_rows ?? []).filter((r) =>
      tab === "closed" ? r.handoff_state === "complete" : r.handoff_state !== "complete",
    );
    return list.reduce(
      (acc, r) => {
        acc.total_open += 1;
        if (r.has_discrepancy) acc.discrepancies += 1;
        else if (r.bucket === "gst_to_issue") acc.gst_to_issue += 1;
        if (r.aging_hours >= AGING_ESCALATE_HOURS) acc.aging_over_48h += 1;
        return acc;
      },
      { gst_to_issue: 0, payments_to_record: 0, discrepancies: 0, aging_over_48h: 0, total_open: 0, cancellations: 0 },
    );
  }, [data, tab]);

  const activeStats = activeType === "contracts" ? contractStats : bookingStats;

  // A booking whose payment was reported but not yet verified has no GST task
  // (that only exists once it is paid), so it is not in booking_rows. It is
  // still open work for accounts, so All open lists it too, ahead of the rest.
  const showVerifyInAll = activeType === "bookings" && tab === "all" && canVerifyPayments;
  const awaitingVerifyInAll =
    activeType === "bookings" && canVerifyPayments ? bookingReportsToVerify + bookingPaymentsToVerify : 0;

  const visibleRows = useMemo(() => {
    if (!data) return [];
    if (tab === "all" || tab === "closed") return data.rows;
    if (tab === "cancellations") return data.rows.filter((r) => !!r.cancellation_requested_at);
    if (tab === "discrepancy") return data.rows.filter((r) => r.has_discrepancy && !r.cancellation_requested_at);
    return data.rows.filter((r) => r.bucket === tab && !r.has_discrepancy && !r.cancellation_requested_at);
  }, [data, tab]);

  const focusedRows = useMemo(
    () =>
      visibleRows.filter((r) => {
        if (focusCycle) {
          const c = rowCycle(r);
          if (focusCycle === ONE_OFF_CYCLE ? c !== null : c !== focusCycle) return false;
        }
        if (focusCustomer && partyDisplay(r) !== focusCustomer) return false;
        return true;
      }),
    [visibleRows, focusCycle, focusCustomer],
  );

  const groupedByOther = useMemo(
    () => (groupBy === "customer" || groupBy === "cycle" ? groupInboxRows(focusedRows, groupBy, partyDisplay) : []),
    [focusedRows, groupBy],
  );

  // Only meaningful on the "All open" tab, where rows needing five different
  // actions are otherwise interleaved by last-updated order. visibleRows is
  // already search-filtered (server-side), so grouping it directly keeps
  // groups in sync with the search box for free.
  const groupedRows = useMemo(() => {
    const map = new Map<ActionGroupKey, InboxRow[]>();
    for (const g of ACTION_GROUPS) map.set(g.key, []);
    for (const row of focusedRows) {
      map.get(getRowActionGroup(row))!.push(row);
    }
    return map;
  }, [focusedRows]);

  const visibleBookingRows = useMemo(() => {
    if (!data?.booking_rows) return [];
    const br = data.booking_rows;
    if (tab === "closed") return br.filter((r) => r.handoff_state === "complete");
    if (tab === "all") return br.filter((r) => r.handoff_state !== "complete");
    if (tab === "cancellations") return [];
    if (tab === "discrepancy") return br.filter((r) => r.has_discrepancy && r.handoff_state !== "complete");
    if (tab === "gst_to_issue") return br.filter((r) => r.bucket === "gst_to_issue" && !r.has_discrepancy && r.handoff_state !== "complete");
    return [];
  }, [data, tab]);

  // Shared row renderer so the flat list and the grouped-by-action sections
  // (both below) render identical rows — same props, same handlers.
  const renderStatementRow = (row: InboxRow) => (
    <InboxRowItem
      key={row.statement_id}
      row={row}
      expanded={expandedId === row.statement_id}
      sending={sendingId === row.statement_id}
      closing={closingId === row.statement_id}
      resending={resendingId === row.statement_id}
      sentConfirmed={sentConfirmedId === row.statement_id}
      onToggle={() => setExpandedId(expandedId === row.statement_id ? null : row.statement_id)}
      onSend={() => handleSend(row.statement_id, row)}
      onClose={() => confirmClick({
        action: A.markAccounted,
        confirmLabel: "Mark as accounted",
        subject: rowSubject(row),
        run: () => void handleAccounted(row.statement_id),
      })}
      onResend={() => confirmClick({
        action: A.resendEmail,
        confirmLabel: "Resend to customer",
        subject: rowSubject(row),
        run: () => void handleResend(row.statement_id),
      })}
      onReopen={currentUserRole === "admin" ? () => void handleReopen(row.statement_id) : undefined}
      onUploaded={() => handleUploaded(row.statement_id)}
      onCancelUpload={() => setExpandedId(null)}
      onGstinUpdated={() => void refreshRow(row.statement_id)}
      onRecordPayment={() => openPayDialog(row)}
      onFocusCycle={setFocusCycle}
      onFocusCustomer={setFocusCustomer}
      onCreditNoteUploaded={() => void load()}
      onViewHistory={() => setHistoryRow({ id: row.statement_id, statement_number: row.statement_number })}
      onQueryChanged={() => void refreshRow(row.statement_id)}
      currentUserRole={currentUserRole}
      onWaived={() => void refreshRow(row.statement_id)}
    />
  );

  return (
    <div className="space-y-4">
      {/* Header row */}
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          Bridge last synced: <strong>{data?.last_synced_at ? timeAgo(data.last_synced_at) : "not yet"}</strong>
        </span>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded-md border px-2 py-1 hover:bg-muted transition-colors disabled:opacity-50"
          aria-label="Refresh"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden />
          Refresh
        </button>
      </div>

      {/* Primary type tabs — Contracts (rental billing_statements) vs Bookings (walk-in booking_gst_tasks) */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveType("contracts")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-semibold border transition-colors ${
            activeType === "contracts"
              ? "bg-foreground text-background border-foreground"
              : "bg-muted/40 text-muted-foreground border-transparent hover:bg-muted"
          }`}
        >
          Contracts
          <span className={`text-xs rounded-full px-1.5 py-0.5 ${activeType === "contracts" ? "bg-background/20" : "bg-muted-foreground/10"}`}>
            {contractStats.total_open}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setActiveType("bookings")}
          className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-semibold border transition-colors ${
            activeType === "bookings"
              ? "bg-foreground text-background border-foreground"
              : "bg-muted/40 text-muted-foreground border-transparent hover:bg-muted"
          }`}
        >
          Bookings
          <span className={`text-xs rounded-full px-1.5 py-0.5 ${activeType === "bookings" ? "bg-background/20" : "bg-muted-foreground/10"}`}>
            {bookingStats.total_open}
          </span>
        </button>
      </div>

      {/* Stat cards — scoped to the active type */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard label="GST to issue" value={activeStats.gst_to_issue} icon={FileText} />
        <StatCard label="Payments to record" value={activeStats.payments_to_record} icon={CheckCircle2} />
        <StatCard label="Discrepancies" value={activeStats.discrepancies} icon={AlertCircle} variant="danger" />
        <StatCard label={`Aging > ${AGING_ESCALATE_HOURS}h`} value={activeStats.aging_over_48h} icon={Clock} variant="warning" />
      </div>

      {/* Filter tabs + search */}
      <div className="border-b flex items-center gap-1 flex-wrap">
        {FILTER_TABS.filter((t) => (t.key !== "to_verify" || canVerifyPayments) && (t.key !== "cancellations" || tab === "cancellations" || activeStats.cancellations > 0)).map((t) => {
          // Counts are tab-aware: open tabs reflect the OPEN summary; the
          // Closed tab can't sensibly show a global count, so it shows the
          // page-size result only when we're on it.
          const count =
            t.key === "all" ? activeStats.total_open + awaitingVerifyInAll
            : t.key === "cancellations" ? activeStats.cancellations
            : t.key === "gst_to_issue" ? activeStats.gst_to_issue
            : t.key === "payment_to_record" ? activeStats.payments_to_record
            : t.key === "to_verify" ? (toVerifyCount ?? undefined)
            : t.key === "discrepancy" ? activeStats.discrepancies
            : t.key === "closed" && tab === "closed" ? (activeType === "contracts" ? visibleRows.length : visibleBookingRows.length)
            : undefined;
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => {
                setTab(t.key);
                setClosedPage(1);
              }}
              className={`px-3 py-2 text-sm border-b-2 -mb-px transition-colors ${
                active
                  ? "border-foreground font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {t.label}
              {count !== undefined && (
                <span className="text-xs text-muted-foreground ml-1">({count})</span>
              )}
            </button>
          );
        })}

        {/* Search — visible on all tabs but most useful on Closed */}
        <div className="ml-auto flex items-center gap-3 flex-wrap">
        {activeType === "contracts" && tab !== "to_verify" && tab !== "closed" && (
          <div className="flex items-center gap-1.5 text-xs">
            <span className="text-muted-foreground">Group by</span>
            <div className="inline-flex rounded-md border overflow-hidden" role="group" aria-label="Group by">
              {INBOX_GROUP_BY_OPTIONS.map((o) => (
                <button
                  key={o.key}
                  type="button"
                  onClick={() => setGroupBy(o.key)}
                  aria-pressed={groupBy === o.key}
                  className={`px-2.5 py-1.5 border-l first:border-l-0 ${
                    groupBy === o.key ? "bg-primary text-primary-foreground" : "hover:bg-muted"
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="relative">
          <Search className="h-3.5 w-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search customer, invoice #, GSTIN…"
            className="text-xs rounded-md border pl-7 pr-7 py-1.5 w-64 focus:outline-none focus:ring-1 focus:ring-foreground/20"
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => setSearchInput("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        </div>
      </div>

      {(focusCycle || focusCustomer) && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted-foreground">Showing only</span>
          {focusCycle && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-200 bg-teal-50 px-2.5 py-1 text-teal-900">
              Cycle: {focusCycle === ONE_OFF_CYCLE ? "one-off" : cycleLabel(focusCycle, false)}
              <button type="button" onClick={() => setFocusCycle(null)} aria-label="Clear cycle focus" className="rounded-full px-1 hover:bg-teal-100">×</button>
            </span>
          )}
          {focusCustomer && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-200 bg-teal-50 px-2.5 py-1 text-teal-900">
              Customer: {focusCustomer}
              <button type="button" onClick={() => setFocusCustomer(null)} aria-label="Clear customer focus" className="rounded-full px-1 hover:bg-teal-100">×</button>
            </span>
          )}
        </div>
      )}

      {openNotice && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 flex items-start justify-between gap-3">
          <span>{openNotice}</span>
          <button type="button" className="text-xs underline" onClick={() => setOpenNotice(null)}>Dismiss</button>
        </div>
      )}

      {/* Worklist */}
      {showVerifyInAll && awaitingVerifyInAll > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium">Awaiting payment verification</h3>
          <p className="text-xs text-muted-foreground -mt-1">
            Reported but not yet checked against the bank. Verify here, then the GST invoice appears under GST to issue.
          </p>
          <BookingPaymentsToVerify
            hideHeading
            search={searchTerm}
            onChanged={() => {
              void loadToVerifyCount();
              void load();
            }}
          />
          <ToVerifyPanel
            hideWhenEmpty
            entityType="booking"
            search={searchTerm}
            onChanged={() => {
              void loadToVerifyCount();
              void load();
            }}
          />
        </div>
      )}
      {tab === "to_verify" ? (
        <div className="space-y-4">
          {activeType === "bookings" && (
            <BookingPaymentsToVerify onChanged={() => void loadToVerifyCount()} search={searchTerm} />
          )}
          <ToVerifyPanel onChanged={() => void loadToVerifyCount()} search={searchTerm} />
        </div>
      ) : error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900">
          <p className="font-medium">Failed to load inbox</p>
          <p className="mt-1">{error}</p>
        </div>
      ) : loading && !data ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          Loading inbox…
        </div>
      ) : (activeType === "contracts" ? focusedRows.length === 0 : visibleBookingRows.length === 0) ? (
        showVerifyInAll && awaitingVerifyInAll > 0 ? null : (
          <EmptyState tab={tab} totalOpen={activeStats.total_open} />
        )
      ) : (
        <>
          {actionError && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900 flex items-start gap-2">
              <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0" aria-hidden />
              <span>{actionError}</span>
            </div>
          )}
          {completions.map((c) => (
            <CompletionBanner key={c.id} completion={c} onDismiss={() => dismissCompletion(c.id)} onGoToRow={goToRow} />
          ))}
          {activeType === "contracts" && tab === "all" && groupBy === "action" ? (
            <div className="space-y-2">
              {ACTION_GROUPS.map((g) => {
                const rows = groupedRows.get(g.key) ?? [];
                if (rows.length === 0) return null;
                const isOpen = groupOverrides[g.key] ?? true;
                return (
                  <div key={g.key} className={`rounded-lg border-2 p-2.5 ${g.wrapCls}`}>
                    {/* Pinned within its section while scrolling; the next group's header pushes it off. */}
                    <button
                      type="button"
                      onClick={() => setGroupOverrides((prev) => ({ ...prev, [g.key]: !isOpen }))}
                      aria-expanded={isOpen}
                      className={`sticky top-0 z-10 w-full flex items-center gap-2 rounded-md px-3 py-2 text-left text-white shadow-sm ${g.headCls}`}
                    >
                      <span className="text-sm font-semibold">{g.title}</span>
                      <span className="text-xs text-white/80">({rows.length})</span>
                      <span className="ml-auto text-sm font-semibold tabular-nums">
                        {formatCurrency(rows.reduce((sum, r) => sum + Number(r.statement_total_amount || 0), 0))}
                      </span>
                      <ChevronDown
                        className={`h-4 w-4 flex-shrink-0 transition-transform ${isOpen ? "" : "-rotate-90"}`}
                        aria-hidden
                      />
                    </button>
                    <p className="text-xs text-muted-foreground my-2">{g.caption}</p>
                    {isOpen && (
                      <ul className="rounded-lg border overflow-hidden divide-y bg-background" role="list">
                        {rows.map(renderStatementRow)}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          ) : activeType === "contracts" && tab !== "closed" && (groupBy === "customer" || groupBy === "cycle") ? (
            <div className="space-y-2">
              {groupedByOther.map((g) => {
                const gk = `${g.kind}:${g.key}`;
                const isOpen = groupOverrides[gk] ?? true;
                return (
                  <div key={gk} className="rounded-lg border-2 border-slate-300 bg-slate-50 p-2.5">
                    <button
                      type="button"
                      onClick={() => setGroupOverrides((prev) => ({ ...prev, [gk]: !isOpen }))}
                      aria-expanded={isOpen}
                      className="sticky top-0 z-10 w-full flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-left text-primary-foreground shadow-sm flex-wrap"
                    >
                      <ChevronDown
                        className={`h-4 w-4 flex-shrink-0 transition-transform ${isOpen ? "" : "-rotate-90"}`}
                        aria-hidden
                      />
                      <span className="text-sm font-semibold">{g.title}</span>
                      {g.subtitle && <span className="font-mono text-[11px] text-primary-foreground/80">{g.subtitle}</span>}
                      <span className="text-xs text-primary-foreground/80">
                        {g.rows.length} invoice{g.rows.length === 1 ? "" : "s"}
                      </span>
                      {g.needs > 0 ? (
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-white text-blue-900 font-medium">
                          {g.needs} need{g.needs === 1 ? "s" : ""} you
                        </span>
                      ) : (
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-white/20 text-primary-foreground">
                          waiting on customer
                        </span>
                      )}
                      <span className="ml-auto text-sm font-semibold tabular-nums">{formatCurrency(g.total)}</span>
                    </button>
                    {isOpen && (
                      <ul className="mt-2 rounded-lg border overflow-hidden divide-y bg-background" role="list">
                        {g.rows.map(renderStatementRow)}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <ul className="rounded-lg border overflow-hidden divide-y" role="list">
              {activeType === "contracts" && focusedRows.map(renderStatementRow)}
              {activeType === "bookings" && visibleBookingRows.map((row) => (
                <BookingInboxRowItem
                  key={row.task_id}
                  row={row}
                  expanded={expandedBookingId === row.task_id}
                  sending={sendingBookingId === row.task_id}
                  closing={closingBookingId === row.task_id}
                  resending={resendingBookingId === row.task_id}
                  sentConfirmed={sentConfirmedBookingId === row.task_id}
                  onToggle={() => setExpandedBookingId(expandedBookingId === row.task_id ? null : row.task_id)}
                  onSend={() => handleBookingSend(row.task_id, row)}
                  onClose={() => confirmClick({
                    action: A.bookingMarkComplete,
                    confirmLabel: "Mark as done",
                    subject: [row.booking_number, row.customer_name ?? row.customer_email, formatCurrency(row.statement_total_amount)].filter(Boolean).join(" · "),
                    run: () => void handleBookingClose(row.task_id),
                  })}
                  onResend={() => handleBookingResend(row.task_id)}
                  onUploaded={() => void load()}
                  onInvoiceUploaded={(info) => handleBookingUploaded(row, info)}
                  onCancelUpload={() => setExpandedBookingId(null)}
                  onVoided={() => void load()}
                  onQueryChanged={() => void load()}
                  currentUserRole={currentUserRole}
                />
              ))}
            </ul>
          )}
          {tab === "closed" && activeType === "contracts" && (
            <div className="flex items-center justify-between pt-2 text-xs text-muted-foreground">
              <span>Page {closedPage} · {visibleRows.length} records</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={closedPage === 1 || loading}
                  onClick={() => {
                    const p = closedPage - 1;
                    setClosedPage(p);
                    void load({ page: p });
                  }}
                  className="px-2 py-1 rounded border hover:bg-muted disabled:opacity-40"
                >
                  ← Prev
                </button>
                <button
                  type="button"
                  disabled={!data?.has_more || loading}
                  onClick={() => {
                    const p = closedPage + 1;
                    setClosedPage(p);
                    void load({ page: p });
                  }}
                  className="px-2 py-1 rounded border hover:bg-muted disabled:opacity-40"
                >
                  Next →
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* ── Record Payment dialog ── */}
      <Dialog open={!!payRow} onOpenChange={(o) => {
        if (!o) {
          setPayRow(null);
          setPayTdsEnabled(false);
          setPayTdsSection("194I");
          setPayTdsAmount("");
        }
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record Payment — {payRow?.statement_number}</DialogTitle>
          </DialogHeader>
          {payRow && (
            <div className="space-y-3">
              <div className="text-sm text-muted-foreground">
                Balance due: <strong className="text-foreground">{formatCurrency(payRow.balance_due)}</strong>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Amount (₹)</Label>
                  <Input type="number" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
                </div>
                <PaymentDateFields value={payDate} onChange={setPayDate} />
              </div>
              <div>
                <Label>Payment mode</Label>
                <Select value={payMode} onValueChange={(v) => { setPayMode(v); setPayGuardMessage(null); setPayOverrideConfirmed(false); }}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="bank_transfer">Bank transfer / NEFT / RTGS</SelectItem>
                    <SelectItem value="upi">UPI</SelectItem>
                    <SelectItem value="cheque">Cheque</SelectItem>
                    <SelectItem value="cash">Cash</SelectItem>
                    <SelectItem value="razorpay">Razorpay (manually reconciled)</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                    {(payDepositAvailable ?? 0) > 0 && (
                      <SelectItem value="deposit_adjustment">Adjustment against deposit</SelectItem>
                    )}
                  </SelectContent>
                </Select>
              </div>
              {!isPayDepositMode && (
                <div>
                  <Label>Reference (UTR / cheque # / txn id)</Label>
                  <Input value={payRef} onChange={(e) => setPayRef(e.target.value)} placeholder="optional" />
                </div>
              )}
              <div>
                <Label>Notes</Label>
                <Input value={payNotes} onChange={(e) => setPayNotes(e.target.value)} placeholder="optional" />
              </div>

              {looksLikeDepositAdjustment(payMode, payDepositAvailable, payRef, payNotes) && !payGuardMessage && (
                <DepositGuardWarning available={payDepositAvailable ?? 0} />
              )}
              {payGuardMessage && (
                <DepositOverrideField
                  message={payGuardMessage}
                  confirmed={payOverrideConfirmed}
                  onConfirmedChange={setPayOverrideConfirmed}
                  reason={payOverrideReason}
                  onReasonChange={setPayOverrideReason}
                />
              )}

              {/* ── Adjustment against deposit block ── */}
              {isPayDepositMode && (
                <div className="rounded-lg border border-teal-200 bg-teal-50/50 p-3 space-y-3">
                  <p className="text-xs text-muted-foreground">
                    Available deposit balance: <span className="font-semibold text-foreground">{formatCurrency(payDepositAvailable ?? 0)}</span>
                  </p>
                  <div className="rounded px-2.5 py-1.5 text-xs font-medium bg-white border border-teal-200">
                    {formatCurrency(payDepositLeg)} from deposit
                    {payRemainderLeg > 0 && <> + {formatCurrency(payRemainderLeg)} via another mode</>}
                    {" = "}{formatCurrency(payDepositLeg + payRemainderLeg)}
                  </div>
                  {payRemainderLeg > 0 && (
                    <div className="grid grid-cols-2 gap-3 pt-1 border-t border-teal-200">
                      <div className="space-y-1">
                        <Label className="text-xs">Remainder payment mode</Label>
                        <Select value={payRemainderMode} onValueChange={setPayRemainderMode}>
                          <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="bank_transfer">Bank transfer / NEFT / RTGS</SelectItem>
                            <SelectItem value="upi">UPI</SelectItem>
                            <SelectItem value="cheque">Cheque</SelectItem>
                            <SelectItem value="cash">Cash</SelectItem>
                            <SelectItem value="razorpay">Razorpay (manually reconciled)</SelectItem>
                            <SelectItem value="other">Other</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Remainder reference</Label>
                        <Input
                          value={payRemainderRef}
                          onChange={(e) => setPayRemainderRef(e.target.value)}
                          placeholder="UTR or cheque number"
                          className="h-9 text-xs"
                        />
                      </div>
                    </div>
                  )}
                  <label className="flex items-center gap-2 text-xs cursor-pointer">
                    <Checkbox checked={payNotifyCustomer} onCheckedChange={(v) => setPayNotifyCustomer(v === true)} />
                    Email the customer a confirmation of this adjustment
                  </label>
                  <p className="text-[11px] text-muted-foreground">
                    This requires admin or manager approval before it settles — the deposit portion won&apos;t reduce
                    the balance due until approved.
                  </p>
                </div>
              )}

              {/* ── TDS deduction block (mirrors AR Receivables Record Payment) ── */}
              {!isPayDepositMode && (
              <div className="rounded-lg border border-border">
                <button
                  type="button"
                  className="w-full flex items-center justify-between px-3 py-2.5 text-sm hover:bg-muted/30 rounded-lg transition-colors"
                  onClick={() => { setPayTdsEnabled((v) => !v); if (!payTdsEnabled) setPayTdsAmount(""); }}
                >
                  <span className="flex items-center gap-2 font-medium">
                    <span className={`w-4 h-4 rounded border flex items-center justify-center text-xs ${payTdsEnabled ? "bg-teal-600 border-teal-600 text-white" : "border-gray-400"}`}>
                      {payTdsEnabled ? "✓" : ""}
                    </span>
                    Client deducted TDS on this payment
                  </span>
                  <span className="text-xs text-muted-foreground">TDS on income</span>
                </button>

                {payTdsEnabled && (
                  <div className="px-3 pb-3 pt-1 space-y-3 border-t">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Label className="text-xs">TDS section *</Label>
                        <Select value={payTdsSection} onValueChange={setPayTdsSection}>
                          <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {TDS_CLIENT_SECTIONS.map((s) => (
                              <SelectItem key={s.code} value={s.code} className="text-xs">
                                <span className="font-mono font-medium">{s.label}</span>
                                <span className="text-muted-foreground ml-1.5">— {s.description}</span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">TDS amount (₹) *</Label>
                        <Input
                          type="number"
                          min={0.01}
                          step="any"
                          value={payTdsAmount}
                          onChange={(e) => setPayTdsAmount(e.target.value)}
                          placeholder="e.g. 1500"
                          className="h-9 text-xs"
                        />
                      </div>
                    </div>
                    {/* Live settlement preview */}
                    {parseFloat(payTdsAmount || "0") > 0 && (
                      <div className={`rounded px-2.5 py-1.5 text-xs font-medium ${
                        Math.abs((parseFloat(payAmount || "0") + parseFloat(payTdsAmount || "0")) - payRow.balance_due) < 1
                          ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                          : "bg-blue-50 text-blue-800 border border-blue-200"
                      }`}>
                        Cash {formatCurrency(parseFloat(payAmount || "0"))} + TDS {formatCurrency(parseFloat(payTdsAmount || "0"))}
                        {" = "}{formatCurrency(parseFloat(payAmount || "0") + parseFloat(payTdsAmount || "0"))}
                        {Math.abs((parseFloat(payAmount || "0") + parseFloat(payTdsAmount || "0")) - payRow.balance_due) < 1
                          ? " ✓ settles invoice"
                          : ""}
                      </div>
                    )}
                    <p className="text-[11px] text-muted-foreground">
                      Invoice settles as: cash received + TDS deducted = invoice total. Tally receipt splits bank + TDS ledger + party.
                    </p>
                  </div>
                )}
              </div>
              )}
            </div>
          )}
          <div className="rounded-md border bg-muted/40 p-3 text-xs">
            <ActionFacts action={A.recordPayment} showFinishes />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPayRow(null)} disabled={paySubmitting}>Cancel</Button>
            <Button
              onClick={() => void submitPayment()}
              disabled={paySubmitting || (!!payGuardMessage && !(payOverrideConfirmed && payOverrideReason.trim().length >= DEPOSIT_OVERRIDE_MIN_REASON_LENGTH))}
            >
              {paySubmitting
                ? <><Loader2 className="h-4 w-4 animate-spin mr-2" />{isPayDepositMode ? "Submitting…" : "Recording…"}</>
                : (isPayDepositMode
                  ? "Submit for approval"
                  : `Record ${formatCurrency(parseFloat(payAmount || "0") || 0)} payment`)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {checkDialog}

      {/* Pre-send confirmation dialog */}
      <InboxSendDialog
        open={sendDialogOpen}
        onOpenChange={(v) => { if (!v) setPendingSend(null); setSendDialogOpen(v); }}
        savedRecipients={pendingSend?.recipients ?? []}
        preview={pendingSend?.type === "statement" ? pendingSend.preview : null}
        sending={!!(sendingId || sendingBookingId)}
        onConfirm={handleSendConfirm}
        action={pendingSend?.type === "booking" ? A.bookingSend : A.sendInvoice}
      />

      {/* History dialog — timeline + communications, open or closed rows */}
      <StatementHistoryDialog
        statementId={historyRow?.id ?? null}
        statementNumber={historyRow?.statement_number ?? null}
        onOpenChange={(open) => { if (!open) setHistoryRow(null); }}
      />
    </div>
  );
}

function StatCard({
  label,
  value,
  icon: Icon,
  variant,
}: {
  label: string;
  value: number;
  icon: React.ComponentType<{ className?: string }>;
  variant?: "danger" | "warning";
}) {
  const valueClass =
    variant === "danger" ? "text-red-700" : variant === "warning" ? "text-amber-700" : "text-foreground";
  return (
    <div className="rounded-lg bg-muted/40 border p-3">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{label}</span>
        <Icon className="h-3.5 w-3.5" aria-hidden />
      </div>
      <div className={`text-2xl font-semibold mt-1 ${valueClass}`}>{value}</div>
    </div>
  );
}

const COMPLETION_TITLES: Record<CompletionInfo["action"], string> = {
  invoice_sent: "GST invoice sent",
  marked_complete: "Marked complete",
  payment_recorded: "Payment recorded",
  deposit_requested: "Deposit adjustment sent for approval",
  resent: "GST invoice emailed again",
  reopened: "Row reopened",
};

/** What is left after each kind of click, with a button to the row when something is. */
function completionNext(c: CompletionInfo, onGoToRow: (id: string) => void): ReceiptNext {
  const go = { label: "Go to the row", onGo: () => onGoToRow(c.id) };
  switch (c.action) {
    case "invoice_sent":
      if (c.kind === "booking") return { text: "Nothing left. The booking row is closed." };
      return c.paid
        ? { text: "Enter it in Tally, then press Mark as accounted on this row.", ...go }
        : { text: "Wait for the customer to pay. Record the payment here when it arrives; the full amount closes the row.", ...go };
    case "payment_recorded":
      return c.balanceLeft && c.balanceLeft > 0
        ? { text: `${formatCurrency(c.balanceLeft)} is still owed. Record it when it arrives.`, ...go }
        : { text: "Paid in full, so the row is closed. Enter the receipt in Tally as usual." };
    case "deposit_requested":
      return { text: "It waits for approval. The row updates once it is approved.", ...go };
    case "reopened":
      return { text: "Fix what was missed, then press Mark as accounted again.", ...go };
    case "resent":
      return { text: "Nothing left. The row stays closed." };
    case "marked_complete":
    default:
      return { text: "Nothing left on this row. It is in the Closed tab." };
  }
}

function CompletionBanner({ completion, onDismiss, onGoToRow }: { completion: CompletionInfo; onDismiss: () => void; onGoToRow: (id: string) => void }) {
  const c = completion;
  return (
    <ActionReceipt
      title={<>
        {COMPLETION_TITLES[c.action]}
        {c.invoiceNumber && <> — <span className="font-mono">{c.invoiceNumber}</span></>}
      </>}
      detail={<>
        {c.identifierLabel} · {c.partyName} · {formatCurrency(c.amount)}
        {c.emailedTo && <> · emailed to <span className="font-medium">{c.emailedTo}</span></>}
      </>}
      next={completionNext(c, onGoToRow)}
      onDismiss={onDismiss}
    />
  );
}

function EmptyState({ tab, totalOpen }: { tab: FilterTab; totalOpen: number }) {
  if (totalOpen === 0) {
    return (
      <div className="rounded-lg border border-dashed p-10 text-center">
        <InboxIcon className="h-8 w-8 text-muted-foreground mx-auto mb-2" aria-hidden />
        <p className="text-sm font-medium">Inbox is empty</p>
        <p className="text-xs text-muted-foreground mt-1">
          New items appear here when a PI is paid, a direct GST invoice is requested,
          or a customer pays via Razorpay link. Use the Upload button on each row
          to attach the Tally invoice, then Save &amp; send.
        </p>
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
      No items in the <strong>{FILTER_TABS.find((t) => t.key === tab)?.label}</strong> filter.
    </div>
  );
}

// ── Lifecycle tracker ──────────────────────────────────────────────────────

type StepStatus = "done" | "current" | "pending";

interface TrackerStep {
  label: string;
  status: StepStatus;
}

function buildSteps(labels: string[], doneFlags: boolean[]): TrackerStep[] {
  return labels.map((label, i) => {
    if (doneFlags[i]) return { label, status: "done" };
    if (i === 0 || doneFlags[i - 1]) return { label, status: "current" };
    return { label, status: "pending" };
  });
}

function InboxRowLifecycleTracker({ row }: { row: InboxRow }) {
  const state = row.handoff_state;
  const paid = row.payment_status === "paid";
  const isComplete = state === "complete";
  const billingMode = row.contract?.billing_mode;

  const inStates = (...ss: string[]) => !!state && ss.includes(state);

  let steps: TrackerStep[];

  if (billingMode === "gst_direct") {
    // Flow 3: GST Direct — customer was never sent a proforma; GST invoice + payment link together
    const gstReady  = inStates("ready_to_send", "gst_sent", "gst_sent_awaiting_payment", "paid_awaiting_receipt_record", "complete");
    const linkSent  = inStates("gst_sent", "gst_sent_awaiting_payment", "paid_awaiting_receipt_record", "complete") || paid;
    const pmtDone   = paid || inStates("paid_awaiting_receipt_record", "complete");
    steps = buildSteps(
      ["GST\nRequested", "GST in\nTally", "Invoice +\nLink Sent", "Collect\nPayment", "Done"],
      [true, gstReady, linkSent, pmtDone, isComplete],
    );
  } else if (row.pi_was_cancelled) {
    // Flow 2: Override — PI was cancelled early so GST invoice is issued before payment
    const gstReady  = inStates("ready_to_send", "gst_sent_awaiting_payment", "paid_awaiting_receipt_record", "complete");
    const emailSent = inStates("gst_sent_awaiting_payment", "paid_awaiting_receipt_record", "complete");
    const pmtDone   = paid || inStates("paid_awaiting_receipt_record", "complete");
    steps = buildSteps(
      ["PI\nCancelled", "GST in\nTally", "Link +\nEmail Sent", "Collect\nPayment", "Done"],
      [true, gstReady, emailSent, pmtDone, isComplete],
    );
  } else {
    // Flow 1: PI-first — payment received before GST invoice is uploaded
    const pmtDone      = paid || inStates("pi_paid_awaiting_gst", "name_check_pending", "ready_to_send", "gst_sent", "paid_awaiting_receipt_record", "complete");
    const gstReady     = inStates("ready_to_send", "gst_sent", "paid_awaiting_receipt_record", "complete");
    const invoiceSent  = inStates("gst_sent", "paid_awaiting_receipt_record", "complete");
    steps = buildSteps(
      ["PI\nSent", "Collect\nPayment", "GST in\nTally", "Invoice\nSent", "Done"],
      [true, pmtDone, gstReady, invoiceSent, isComplete],
    );
  }

  const flowLabel =
    billingMode === "gst_direct"
      ? "GST Direct"
      : row.pi_was_cancelled
      ? "Override"
      : "PI-first";

  return (
    <div className="col-span-2 pt-2 pb-0.5">
      <div className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide mb-1.5">
        {flowLabel}
      </div>
      <div className="flex items-start">
        {steps.map((step, i) => (
          <Fragment key={step.label}>
            <div className="flex flex-col items-center" style={{ minWidth: 52 }}>
              <div
                className={`h-5 w-5 rounded-full flex items-center justify-center border-2 text-[10px] font-semibold ${
                  step.status === "done"
                    ? "bg-green-500 border-green-500 text-white"
                    : step.status === "current"
                    ? "bg-blue-500 border-blue-500 text-white"
                    : "border-gray-200 bg-white text-gray-300"
                }`}
              >
                {step.status === "done" ? <CheckCircle2 className="h-3 w-3" /> : String(i + 1)}
              </div>
              <div
                className={`text-[10px] mt-0.5 text-center leading-tight whitespace-pre-line ${
                  step.status === "done"
                    ? "text-green-700"
                    : step.status === "current"
                    ? "text-blue-700 font-medium"
                    : "text-muted-foreground opacity-50"
                }`}
              >
                {step.label}
              </div>
            </div>
            {i < steps.length - 1 && (
              <div
                className={`flex-1 h-0.5 mt-2.5 rounded-full ${
                  step.status === "done" ? "bg-green-300" : "bg-gray-100"
                }`}
              />
            )}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

function formatSentAt(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" });
}

const InboxRowItem = memo(function InboxRowItem({
  row,
  expanded,
  sending,
  closing,
  resending,
  sentConfirmed,
  onToggle,
  onSend,
  onClose,
  onResend,
  onUploaded,
  onCancelUpload,
  onGstinUpdated,
  onRecordPayment,
  onFocusCycle,
  onFocusCustomer,
  onViewHistory,
  onQueryChanged,
  currentUserRole,
  onWaived,
  onCreditNoteUploaded,
  onReopen,
}: {
  row: InboxRow;
  expanded: boolean;
  sending: boolean;
  closing: boolean;
  resending: boolean;
  sentConfirmed: boolean;
  onToggle: () => void;
  onSend: () => void;
  onClose: () => void;
  onResend: () => void;
  onUploaded: () => void;
  onCancelUpload: () => void;
  onGstinUpdated: () => void;
  onRecordPayment: () => void;
  onFocusCycle?: (cycle: string) => void;
  onFocusCustomer?: (customer: string) => void;
  onViewHistory: () => void;
  onQueryChanged: () => void;
  currentUserRole: string;
  onWaived: () => void;
  onCreditNoteUploaded: () => void;
  /** Admin only: undo Mark as accounted. */
  onReopen?: () => void;
}) {
  const [creditNoteOpen, setCreditNoteOpen] = useState(false);
  const [gstinEditing, setGstinEditing] = useState(false);
  const [gstinInput, setGstinInput] = useState("");
  const [gstinSaving, setGstinSaving] = useState(false);
  const [gstinError, setGstinError] = useState<string | null>(null);
  // Auto-open the payment panel for pi_paid_awaiting_gst so the amount is
  // immediately visible — user can still collapse it via the toggle button.
  const [paymentOpen, setPaymentOpen] = useState(
    row.handoff_state === "pi_paid_awaiting_gst" && row.payments_received.length > 0,
  );
  const [queryOpen, setQueryOpen] = useState(false);
  const [reportSheet, setReportSheet] = useState<{ query_id: string; entity_type: string; entity_id: string; title: string } | null>(null);
  const [waivePromptOpen, setWaivePromptOpen] = useState(false);
  const [waiveReasonInput, setWaiveReasonInput] = useState("");
  const [waiving, setWaiving] = useState(false);
  const [waiveContracts, setWaiveContracts] = useState<{ id: string; contract_number: string }[] | null>(null);
  const [waiveSelectedContract, setWaiveSelectedContract] = useState("");

  const handleWaiveConfirm = async () => {
    const reason = waiveReasonInput.trim();
    if (!reason) return;
    if (waiveContracts && !waiveSelectedContract) return;
    setWaiving(true);
    try {
      const res = await fetch(`/api/billing-statements/${row.statement_id}/waive-gst`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason,
          ...(waiveSelectedContract ? { contract_id: waiveSelectedContract } : {}),
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409 && body.needs_contract_selection) {
          setWaiveContracts(body.contracts);
          return;
        }
        toast.error(body.error || "Failed to recategorize");
        return;
      }
      toast.success("Recategorized as a security deposit — closed, no GST invoice required");
      setWaivePromptOpen(false);
      setWaiveReasonInput("");
      setWaiveContracts(null);
      setWaiveSelectedContract("");
      onWaived();
    } catch {
      toast.error("Failed — check your connection");
    } finally {
      setWaiving(false);
    }
  };

  const handleGstinSave = async () => {
    const val = gstinInput.trim().toUpperCase();
    if (!GSTIN_RE.test(val)) {
      setGstinError("Invalid GSTIN format (e.g. 29AABCU9603R1ZX)");
      return;
    }
    const leadId = row.contract?.lead?.id ?? row.proposal?.lead?.id ?? row.invoice?.lead?.id;
    if (!leadId) return;
    setGstinSaving(true);
    setGstinError(null);
    try {
      const res = await fetch(`/api/leads/${leadId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gst_number: val }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      setGstinEditing(false);
      setGstinInput("");
      onGstinUpdated();
    } catch (e) {
      setGstinError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setGstinSaving(false);
    }
  };

  const aging = row.aging_hours;
  const agingClass =
    aging >= AGING_ESCALATE_HOURS ? "text-red-700" : aging >= 24 ? "text-amber-700" : "text-muted-foreground";

  // A requested cancellation turns the row into a credit-note task: the
  // payment / send / accounted actions would all be wrong for an invoice that
  // is being withdrawn, so they are switched off while it is pending.
  const cancelling = !!row.cancellation_requested_at && !row.is_voided;
  const canUploadCreditNote = cancelling && (currentUserRole === "accounts" || currentUserRole === "admin");
  const canUpload = !cancelling &&
    (row.handoff_state === "pi_paid_awaiting_gst" || row.handoff_state === "direct_gst_requested");
  const canSend = !cancelling && row.handoff_state === "ready_to_send" && !row.has_discrepancy;
  // An uploaded invoice that has not gone out yet can be corrected in place.
  const canReplace = !cancelling
    && (row.handoff_state === "ready_to_send" || row.handoff_state === "gst_sent_awaiting_payment" || row.handoff_state === "gst_sent")
    && !!row.latest_upload
    && (currentUserRole === "accounts" || currentUserRole === "admin");
  const canRecordPayment = !cancelling && (
    row.handoff_state === "gst_sent_awaiting_payment"
    || row.handoff_state === "paid_awaiting_receipt_record");
  const canMarkAccounted = !cancelling && row.handoff_state === "gst_sent";
  const hasUpload = row.latest_upload !== null;
  const isClosed = row.handoff_state === "complete";

  // Billing address for whoever the invoice actually bills — a case/aggregator
  // (VO) party if one applies, otherwise the lead behind the contract/proposal/invoice.
  const displayAddress =
    voBillParty(row)?.address
    ?? leadAddress(row.contract?.lead ?? row.proposal?.lead ?? row.invoice?.lead ?? null);

  // Tally bridge match status — derived from latest_snapshot + has_discrepancy.
  // Bridge v2 isn't deployed yet, so most rows will be "not synced".
  const bridgeStatus: { label: string; cls: string; title: string } = (() => {
    if (row.has_discrepancy) {
      return {
        label: "Tally: drift",
        cls: "bg-red-50 text-red-900 border-red-200",
        title: "Tally voucher exists but its amount differs from the CRM statement",
      };
    }
    if (row.latest_snapshot && row.latest_snapshot.match_confidence === "exact") {
      return {
        label: "Tally: matched",
        cls: "bg-green-50 text-green-900 border-green-200",
        title: "Voucher seen in Tally and matched to this statement",
      };
    }
    if (row.latest_snapshot) {
      return {
        label: "Tally: partial",
        cls: "bg-amber-50 text-amber-900 border-amber-200",
        title: `Snapshot match confidence: ${row.latest_snapshot.match_confidence ?? "unmatched"}`,
      };
    }
    return {
      label: "Tally: not synced",
      cls: "bg-muted text-muted-foreground border-border",
      title: "No voucher in tally_voucher_snapshots for this statement yet",
    };
  })();

  return (
    <li
      className={cancelling
        ? "bg-red-50 hover:bg-red-100/70 border-l-4 border-red-500 transition-colors rounded"
        : "hover:bg-muted/30 transition-colors rounded"}
      data-statement-id={row.statement_id}
    >
      <div className="p-3 md:p-4 grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 items-start">
        {/* ── Line 1 ── primary identity */}
        <div className="min-w-0 flex items-baseline gap-2 flex-wrap">
          {cancelling ? (
            <span className="text-[11px] px-2 py-0.5 rounded-full border flex-shrink-0 bg-red-100 text-red-800 border-red-300 font-medium">
              <Ban className="h-2.5 w-2.5 inline -mt-0.5 mr-0.5" aria-hidden />
              Cancellation requested
            </span>
          ) : row.gst_waived_at ? (
            <span
              className="text-[11px] px-2 py-0.5 rounded-full border flex-shrink-0 bg-green-50 text-green-800 border-green-200"
              title={row.gst_waived_reason ? `No GST required: ${row.gst_waived_reason}` : "No GST required"}
            >
              <Receipt className="h-2.5 w-2.5 inline -mt-0.5 mr-0.5" aria-hidden />
              Deposit · no GST required
            </span>
          ) : (
            <span
              className={`text-[11px] px-2 py-0.5 rounded-full border flex-shrink-0 ${bucketBadgeClass(row.bucket, row.has_discrepancy)}`}
            >
              {statusLabel(row)}
            </span>
          )}
          <InvoiceReasonStamp reason={invoiceReasonFor(row)} />
          <button
            type="button"
            onClick={() => onFocusCustomer?.(partyDisplay(row))}
            title="Show only this customer"
            className="font-medium text-sm truncate text-left hover:underline"
          >
            {partyDisplay(row)}
          </button>
        </div>
        <div className="text-right">
          {rowCycle(row) ? (
            <button
              type="button"
              onClick={() => onFocusCycle?.(rowCycle(row)!)}
              title={`Billing cycle ${cycleLabel(rowCycle(row)!, false)} — click to show only this cycle`}
              className="mb-1 inline-block rounded-md bg-primary px-2.5 py-0.5 text-xs font-semibold tracking-wide text-primary-foreground hover:opacity-90"
            >
              {cycleLabel(rowCycle(row)!, true)}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onFocusCycle?.(ONE_OFF_CYCLE)}
              title="No billing cycle — click to show only one-off invoices"
              className="mb-1 inline-block rounded-md border border-violet-300 bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-900 hover:bg-violet-100"
            >
              One-off{row.statement_created_at ? ` · ${formatDate(row.statement_created_at)}` : ""}
            </button>
          )}
          <div className="font-medium tabular-nums text-sm">
            {formatCurrency(row.statement_total_amount)}
          </div>
        </div>

        {/* ── Line 2 ── meta: contract / statement / state / aging */}
        <div className="min-w-0 text-xs text-muted-foreground truncate">
          {row.contract ? (
            <>
              <span className="font-mono">{row.contract.contract_number}</span>
              {row.contract.title && <span> · {row.contract.title}</span>}
              <span> · </span>
            </>
          ) : row.proposal ? (
            <>
              <span className="font-mono">{row.proposal.proposal_number}</span>
              <span className="text-[10px] ml-1 px-1 py-0.5 rounded bg-muted/60">Proposal PI</span>
              <span> · </span>
            </>
          ) : row.invoice ? (
            <>
              <span className="font-mono">{row.invoice.invoice_number}</span>
              <span className="text-[10px] ml-1 px-1 py-0.5 rounded bg-muted/60">Ad-hoc Invoice</span>
              <span> · </span>
            </>
          ) : null}
          <span className="font-mono">{row.statement_number ?? "(no number)"}</span>
          {row.latest_upload?.tally_invoice_number && (
            <span className="font-mono text-foreground"> → {row.latest_upload.tally_invoice_number}</span>
          )}
          <span> · {row.handoff_state ? HANDOFF_STATE_LABELS[row.handoff_state] : "Draft"}</span>
          {row.contract?.billing_mode === "gst_direct" && <span> · direct GST</span>}
          {row.tally_credit_note_number && (
            <span className="font-mono text-red-700" title="Cancelled via credit note">
              {" "}· Cancelled via {row.tally_credit_note_number}
            </span>
          )}
        </div>
        <div className={`text-xs ${agingClass} text-right`}>
          {aging < 1 ? "just now" : aging < 24 ? `${aging}h ago` : `${Math.floor(aging / 24)}d ago`}
        </div>

        {/* ── Line 3 ── pills: payment status · GSTIN · IRN req · Tally · period */}
        <div className="col-span-2 flex items-center gap-1.5 flex-wrap text-[11px]">
          {(() => {
            const ps = paymentStatusBadge(row.payment_status);
            return (
              <span className={`px-1.5 py-0.5 rounded border font-medium ${ps.cls}`} title="Payment status">
                {ps.label}
              </span>
            );
          })()}
          {row.po_number && (
            <span
              className="font-mono px-1.5 py-0.5 rounded bg-violet-50 text-violet-900 border border-violet-200 font-medium"
              title="Customer PO Number — put this on the Tally invoice"
            >
              PO: {row.po_number}
            </span>
          )}
          {(row.contract?.lead?.gst_number ?? row.proposal?.lead?.gst_number ?? row.invoice?.lead?.gst_number ?? voBillParty(row)?.gstin) ? (
            <span className="font-mono px-1.5 py-0.5 rounded bg-muted/60 text-muted-foreground" title="Customer GSTIN">
              {row.contract?.lead?.gst_number ?? row.proposal?.lead?.gst_number ?? row.invoice?.lead?.gst_number ?? voBillParty(row)?.gstin}
            </span>
          ) : gstinEditing ? (
            <span className="flex items-center gap-1 flex-wrap">
              <input
                autoFocus
                type="text"
                value={gstinInput}
                onChange={(e) => { setGstinInput(e.target.value.toUpperCase()); setGstinError(null); }}
                onKeyDown={(e) => { if (e.key === "Enter") void handleGstinSave(); if (e.key === "Escape") { setGstinEditing(false); setGstinInput(""); setGstinError(null); } }}
                placeholder="29AABCU9603R1ZX"
                maxLength={15}
                className="font-mono text-[11px] px-1.5 py-0.5 rounded border focus:outline-none focus:ring-1 focus:ring-foreground/30 w-36 uppercase"
              />
              <button
                type="button"
                onClick={() => void handleGstinSave()}
                disabled={gstinSaving}
                className="inline-flex items-center gap-0.5 text-[11px] px-1.5 py-0.5 rounded bg-foreground text-background disabled:opacity-50"
              >
                {gstinSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                Save
              </button>
              <button
                type="button"
                onClick={() => { setGstinEditing(false); setGstinInput(""); setGstinError(null); }}
                className="text-[11px] px-1.5 py-0.5 rounded border hover:bg-muted"
              >
                Cancel
              </button>
              {gstinError && <span className="text-red-600 text-[11px]">{gstinError}</span>}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => (row.contract?.lead?.id ?? row.proposal?.lead?.id ?? row.invoice?.lead?.id) && setGstinEditing(true)}
              disabled={!(row.contract?.lead?.id ?? row.proposal?.lead?.id ?? row.invoice?.lead?.id)}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 disabled:opacity-40 disabled:cursor-not-allowed"
              title="GSTIN missing — click to add"
            >
              <Pencil className="h-2.5 w-2.5" />
              no GSTIN
            </button>
          )}
          <span
            className={`px-1.5 py-0.5 rounded border ${
              row.irn_required
                ? "bg-blue-50 text-blue-900 border-blue-200"
                : "bg-muted/60 text-muted-foreground border-transparent"
            }`}
            title={row.irn_required ? "A-series invoice + IRN required" : "B-series invoice, no IRN"}
          >
            {row.irn_required ? "IRN required" : "no IRN"}
          </span>
          <span
            className={`px-1.5 py-0.5 rounded border ${bridgeStatus.cls}`}
            title={bridgeStatus.title}
          >
            {bridgeStatus.label}
          </span>
          {(row.line_items?.statement_type as string | null) === "reimbursement" ? (
            <span className="px-1.5 py-0.5 rounded border bg-violet-50 text-violet-900 border-violet-200" title="Purchase re-billed to the customer at cost — no billing period">
              Reimbursement
            </span>
          ) : row.period_start && row.period_end && (
            <span className="text-muted-foreground">
              {row.period_start} → {row.period_end}
            </span>
          )}
        </div>

        {cancelling && (
          <div className="col-span-2 text-xs text-red-900 bg-red-100/70 border border-red-200 rounded px-2.5 py-1.5">
            <b>Credit note needed.</b> Requested {formatDate(row.cancellation_requested_at as string)}
            {row.cancellation_requested_by_name ? ` by ${row.cancellation_requested_by_name}` : ""}
            {row.cancellation_reason ? <> — “{row.cancellation_reason}”</> : null}
            . Issue the credit note in Tally, then upload it here. Nothing is sent to the customer.
          </div>
        )}
        {row.is_voided && row.lifecycle_stage === "cancelled" && (
          <div className="col-span-2 text-xs text-red-900 bg-red-50 border border-red-200 rounded px-2.5 py-1.5">
            <b>Cancelled</b>
            {row.tally_credit_note_number ? ` via credit note ${row.tally_credit_note_number}` : ""}
            {row.cancellation_requested_by_name
              ? ` · requested by ${row.cancellation_requested_by_name}${row.cancellation_requested_at ? ` on ${formatDate(row.cancellation_requested_at)}` : ""}`
              : ""}
            {(row.cancellation_reason ?? row.void_reason) ? <> — “{row.cancellation_reason ?? row.void_reason}”</> : null}
          </div>
        )}
        {/* ── Billing address — accounts needs this to raise the Tally invoice ── */}
        {displayAddress && (
          <div className="col-span-2 flex items-start gap-1 text-[11px] text-muted-foreground" title={displayAddress}>
            <MapPin className="h-3 w-3 flex-shrink-0 mt-0.5" aria-hidden />
            <span className="truncate">{displayAddress}</span>
          </div>
        )}

        {/* ── Note the requester left for accounts (e.g. reimbursement billing) ── */}
        {accountsNoteFor(row) && <AccountsNote note={accountsNoteFor(row)!} compact />}

        {/* ── Lifecycle tracker ── */}
        <InboxRowLifecycleTracker row={row} />

        {/* ── Discrepancy or upload-pending banner (only when present) ── */}
        {(row.has_discrepancy || (row.latest_upload && !canSend)) && (
          <div className="col-span-2">
            {row.has_discrepancy && row.discrepancy_reason && (
              <div className="text-xs text-red-700 flex items-start gap-1">
                <AlertCircle className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" aria-hidden />
                <span>{row.discrepancy_reason}</span>
              </div>
            )}
            {row.latest_upload && !canSend && (
              <div className="text-xs text-muted-foreground">
                Upload: <span className="font-mono">{row.latest_upload.tally_invoice_number}</span>
                {row.latest_upload.name_check_status === "pending" && (
                  <span className="text-amber-700 ml-1">· name check pending</span>
                )}
              </div>
            )}
          </div>
        )}

        {/* ── Actions row ── */}
        <div className="col-span-2 flex items-center gap-1.5 flex-wrap justify-end pt-1">
          <button
            type="button"
            onClick={onViewHistory}
            className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border hover:bg-muted"
            title="Timeline and communications sent for this statement"
          >
            <History className="h-3 w-3" />
            History
          </button>
          <InboxQueryButton
            open={queryOpen}
            openCount={row.open_query_count}
            onToggle={() => setQueryOpen((v) => !v)}
            title="Raise or answer a question about this statement"
          />
          {row.reported_payments.map((rp) => (
            <button
              key={rp.id}
              type="button"
              onClick={() => setReportSheet({
                query_id: rp.query_id,
                entity_type: rp.entity_type,
                entity_id: rp.entity_id,
                title: partyDisplay(row),
              })}
              className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
              title={`Reported by ${rp.reported_by_name ?? "someone"} — open to accept, verify or reject`}
            >
              <IndianRupee className="h-3 w-3" />
              Payment reported · {formatCurrency(rp.amount)} · {reportedModeLabel(rp.payment_mode)}
            </button>
          ))}
          {row.payments_received.length > 0 && (
            <button
              type="button"
              onClick={() => setPaymentOpen((v) => !v)}
              className={`inline-flex items-center gap-1 text-xs px-2 py-1 rounded border transition-colors ${
                paymentOpen ? "bg-green-50 border-green-300 text-green-800" : "hover:bg-muted"
              }`}
            >
              <IndianRupee className="h-3 w-3" />
              Payment ({row.payments_received.length})
              {paymentOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          )}
          {!row.pi_was_cancelled && row.contract?.billing_mode !== "gst_direct" && (
            <a
              href={`/api/billing-statements/${row.statement_id}/proforma-pdf`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border hover:bg-muted"
              title="Open the CRM-generated proforma invoice PDF (original bill)"
            >
              <FileDown className="h-3 w-3" />
              View PI
            </a>
          )}
          {hasUpload && (
            <a
              href={`/api/billing-statements/${row.statement_id}/gst-invoice-pdf`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border hover:bg-muted"
              title="Open the GST tax invoice PDF uploaded by accounts"
            >
              <FileCheck className="h-3 w-3" />
              View GST
            </a>
          )}
          {canUpload && !isClosed && (
            <button
              type="button"
              onClick={onToggle}
              className={`inline-flex items-center gap-1 text-xs px-2 py-1 rounded ${
                row.handoff_state === "pi_paid_awaiting_gst"
                  ? "bg-foreground text-background hover:opacity-90"
                  : "border hover:bg-muted"
              }`}
              aria-expanded={expanded}
            >
              {expanded ? (
                <><ChevronUp className="h-3 w-3" /> Close</>
              ) : (
                <><Upload className="h-3 w-3" /> Upload GST invoice <ChevronDown className="h-3 w-3" /></>
              )}
            </button>
          )}
          {canUpload && !isClosed && !!row.invoice && !row.gst_waived_at
            && (currentUserRole === "accounts" || currentUserRole === "admin")
            && !waivePromptOpen && (
            <ActionTip action={A.recategorizeDeposit}>
              <button
                type="button"
                onClick={() => setWaivePromptOpen(true)}
                className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border border-green-300 text-green-800 hover:bg-green-50"
              >
                <Receipt className="h-3 w-3" />
                Mark as deposit — no GST
              </button>
            </ActionTip>
          )}
          {waivePromptOpen && (
            <div className="col-span-2 w-full rounded border border-green-200 bg-green-50/50 p-2 space-y-2">
              <textarea
                autoFocus
                rows={2}
                value={waiveReasonInput}
                onChange={(e) => setWaiveReasonInput(e.target.value)}
                placeholder="Reason (e.g. refundable security deposit for Cabin 4, collected via this ad-hoc invoice) — at least 10 characters"
                className="w-full text-xs px-2 py-1.5 rounded border focus:outline-none focus:ring-1 focus:ring-foreground/30"
              />
              {waiveContracts && (
                <select
                  value={waiveSelectedContract}
                  onChange={(e) => setWaiveSelectedContract(e.target.value)}
                  className="w-full text-xs px-2 py-1.5 rounded border"
                >
                  <option value="">This customer has more than one active contract — pick which to credit</option>
                  {waiveContracts.map((c) => (
                    <option key={c.id} value={c.id}>{c.contract_number}</option>
                  ))}
                </select>
              )}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleWaiveConfirm()}
                  disabled={waiving || waiveReasonInput.trim().length < 10 || (!!waiveContracts && !waiveSelectedContract)}
                  className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded bg-green-700 text-white hover:opacity-90 disabled:opacity-50"
                >
                  {waiving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                  Confirm — close without GST
                </button>
                <button
                  type="button"
                  onClick={() => { setWaivePromptOpen(false); setWaiveReasonInput(""); setWaiveContracts(null); setWaiveSelectedContract(""); }}
                  className="text-xs px-2 py-1 rounded border hover:bg-muted"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
          {canSend && (
            <ActionTip action={A.sendInvoice}>
              <button
                type="button"
                onClick={onSend}
                disabled={sending}
                className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded bg-foreground text-background hover:opacity-90 disabled:opacity-50"
              >
                <SizeDot action={A.sendInvoice} />
                {sending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                {sending ? "Sending…" : "Retry send"}
              </button>
            </ActionTip>
          )}
          {canReplace && !isClosed && (
            <ActionTip action={A.replaceInvoice}>
              <button
                type="button"
                onClick={onToggle}
                className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border hover:bg-muted"
                aria-expanded={expanded}
              >
                {expanded ? <><ChevronUp className="h-3 w-3" /> Close</> : <><SizeDot action={A.replaceInvoice} /><Upload className="h-3 w-3" /> Replace invoice</>}
              </button>
            </ActionTip>
          )}
          {canUploadCreditNote && (
            <ActionTip action={A.uploadCreditNote}>
              <button
                type="button"
                onClick={() => setCreditNoteOpen(true)}
                className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded bg-red-600 text-white hover:bg-red-700"
              >
                <Upload className="h-3 w-3" />
                Upload credit note
              </button>
            </ActionTip>
          )}
          {cancelling && !canUploadCreditNote && (
            <span className="text-xs text-red-800">Awaiting credit note from Accounts</span>
          )}
          {canRecordPayment && (
            <ActionTip action={A.recordPayment}>
              <button
                type="button"
                onClick={onRecordPayment}
                className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded bg-foreground text-background hover:opacity-90"
              >
                <SizeDot action={A.recordPayment} />
                <IndianRupee className="h-3 w-3" />
                Record payment
              </button>
            </ActionTip>
          )}
          {canMarkAccounted && (
            <ActionTip action={A.markAccounted}>
              <button
                type="button"
                onClick={onClose}
                disabled={closing}
                className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border hover:bg-muted disabled:opacity-50"
              >
                <SizeDot action={A.markAccounted} />
                {closing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                {closing ? "Saving…" : "Mark as accounted"}
              </button>
            </ActionTip>
          )}
          {isClosed && onReopen && (
            <ActionTip action={A.reopenAccounted}>
              <button
                type="button"
                onClick={onReopen}
                disabled={closing}
                className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border hover:bg-muted disabled:opacity-50"
              >
                <SizeDot action={A.reopenAccounted} />
                {closing ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                {closing ? "Reopening…" : "Reopen"}
              </button>
            </ActionTip>
          )}
          {isClosed && row.latest_upload && (
            <div className="flex flex-col items-end gap-0.5">
              <div className="flex items-center gap-1">
                <ActionTip action={A.resendEmail}>
                  <button
                    type="button"
                    onClick={onResend}
                    disabled={resending}
                    className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border hover:bg-muted disabled:opacity-50"
                  >
                    <SizeDot action={A.resendEmail} />
                    {resending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                    {resending ? "Sending…" : "Resend email"}
                  </button>
                </ActionTip>
              </div>
              {sentConfirmed ? (
                <span className="text-[10px] text-green-700 flex items-center gap-0.5">
                  <Check className="h-3 w-3" /> Sent successfully
                </span>
              ) : row.gst_invoice_sent_at ? (
                <span className="text-[10px] text-muted-foreground">
                  Last sent: {formatSentAt(row.gst_invoice_sent_at)}
                </span>
              ) : null}
            </div>
          )}
        </div>
      </div>
      {queryOpen && (
        <div className="mx-3 mb-2 md:mx-4 border-t pt-2">
          <QueryThreadPanel entityType="billing_statement" entityId={row.statement_id} onChanged={onQueryChanged} />
        </div>
      )}
      <ReportedPaymentSheet
        report={reportSheet}
        onClose={() => setReportSheet(null)}
        onChanged={onQueryChanged}
      />
      {creditNoteOpen && (
        <CreditNoteUploadDialog
          statement={{
            id: row.statement_id,
            statement_number: row.statement_number,
            tally_invoice_number: row.latest_upload?.tally_invoice_number ?? null,
            total_amount: row.statement_total_amount,
            payment_status: row.payment_status,
          }}
          defaultReason={row.cancellation_reason ?? ""}
          onCancelled={() => { setCreditNoteOpen(false); onCreditNoteUploaded(); }}
          onClose={() => setCreditNoteOpen(false)}
        />
      )}
      {expanded && (canUpload || canReplace) && (
        <TallyInboxUploadForm
          row={row}
          replace={canReplace}
          onUploaded={onUploaded}
          onCancel={onCancelUpload}
        />
      )}
      {paymentOpen && row.payments_received.length > 0 && (
        <div className="mx-3 mb-2 md:mx-4">
          <StatementPaymentPanel
            payments={row.payments_received}
            totalAmount={row.statement_total_amount}
            nextStepMessage={
              row.handoff_state === "pi_paid_awaiting_gst"
                ? "Statement fully paid — issue the GST invoice in Tally, then upload it here."
                : undefined
            }
          />
        </div>
      )}
    </li>
  );
}, (prev, next) =>
  // Callback props are re-created every parent render regardless — comparing
  // them by reference would defeat the memo. They all just forward to
  // useCallback-stabilized handlers with `row` (or its id) as the argument,
  // so skipping a re-render when `row` itself hasn't changed is safe:
  // refreshRow() only creates a new row object for the one row that
  // actually changed, leaving every other row's reference untouched.
  prev.row === next.row &&
  prev.expanded === next.expanded &&
  prev.sending === next.sending &&
  prev.closing === next.closing &&
  prev.resending === next.resending &&
  prev.sentConfirmed === next.sentConfirmed
);

// ── Booking payment confirmation helpers ────────────────────────────────────
// StatementPaymentPanel and paymentModeLabel now live in
// @/components/billing/payment-collected-panel (shared with the ad-hoc
// invoice payment popover on the lead page).

import type { BookingPaymentConfirmation } from "@/lib/tally-handoff";

/**
 * Hours to show beside a booking's time range. Prefers the real start/end
 * window; falls back to `duration_hours` only when the times are missing
 * (check-in/out-only rows). `duration_hours` is a billing day-unit ("1") for
 * daily-priced spaces, so it must never be rendered as elapsed time on its own.
 */
function formatWindowHours(
  startTime: string | null | undefined,
  endTime: string | null | undefined,
  durationHours: number | null | undefined
): string {
  const h = startTime && endTime ? bookingWindowHours(startTime, endTime) : Number(durationHours ?? 0);
  return Number.isInteger(h) ? String(h) : h.toFixed(1).replace(/\.0$/, "");
}

function BookingPaymentPill({ confirmations }: { confirmations: BookingPaymentConfirmation[] }) {
  const [zoomedUrl, setZoomedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (confirmations.length === 0) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 flex-shrink-0">
        ⚠ Payment unverified
      </span>
    );
  }
  const latest = confirmations[0];
  const ref = latest.razorpay_payment_id ?? latest.payment_reference;
  // A booking paid in two goes (e.g. UPI, then cash for an extra) must not read as just the last mode.
  const modeLabels = [...new Set(confirmations.map((c) => paymentModeLabel(c.payment_mode)))];

  const handleViewScreenshot = async () => {
    setLoading(true);
    try {
      const supabase = createClient();
      const { data } = await supabase.storage
        .from("crm-documents")
        .createSignedUrl(latest.screenshot_path!, 3600);
      if (data?.signedUrl) setZoomedUrl(data.signedUrl);
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <span className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-green-50 text-green-800 border border-green-200 flex-shrink-0">
        <CheckCircle2 className="h-2.5 w-2.5" />
        Paid · {modeLabels.join(" + ")}{modeLabels.length === 1 && ref ? ` · ${ref.slice(-8)}` : ""}
        {latest.screenshot_path && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); handleViewScreenshot(); }}
            disabled={loading}
            title="View payment screenshot"
            className="ml-0.5 hover:text-green-950"
          >
            {loading ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : <ImageIcon className="h-2.5 w-2.5" />}
          </button>
        )}
      </span>

      {zoomedUrl && (
        <div
          className="fixed inset-0 z-[200] bg-black/80 flex flex-col items-center justify-center p-6 cursor-pointer"
          onClick={() => setZoomedUrl(null)}
        >
          <button
            className="absolute top-4 right-4 text-white/80 hover:text-white transition-colors"
            onClick={() => setZoomedUrl(null)}
          >
            <X className="h-8 w-8" />
          </button>
          <div className="bg-white rounded-2xl p-3 shadow-2xl max-w-[90vw] max-h-[85vh]" onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={zoomedUrl}
              alt="UPI payment confirmation screenshot"
              className="max-w-[85vw] max-h-[80vh] object-contain rounded"
            />
          </div>
          <p className="text-white/40 text-xs mt-3">Tap anywhere to close</p>
        </div>
      )}
    </>
  );
}

function BookingPaymentPanel({
  confirmations,
  totalAmount,
}: {
  confirmations: BookingPaymentConfirmation[];
  totalAmount: number;
}) {
  const totalConfirmed = confirmations.reduce((s, p) => s + p.amount, 0);
  const isFullyPaid = Math.abs(totalConfirmed - totalAmount) < 0.5;
  const [zoomedUrl, setZoomedUrl] = useState<string | null>(null);
  const [loadingScreenshotId, setLoadingScreenshotId] = useState<string | null>(null);

  const handleViewScreenshot = useCallback(async (paymentId: string, screenshotPath: string) => {
    setLoadingScreenshotId(paymentId);
    try {
      const supabase = createClient();
      const { data } = await supabase.storage
        .from("crm-documents")
        .createSignedUrl(screenshotPath, 3600);
      if (data?.signedUrl) setZoomedUrl(data.signedUrl);
    } finally {
      setLoadingScreenshotId(null);
    }
  }, []);

  if (confirmations.length === 0) {
    return (
      <div className="mx-3 mb-2 md:mx-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
        <div className="flex items-center gap-1.5 font-medium mb-0.5">
          <AlertCircle className="h-3.5 w-3.5" />
          No confirmed payment records found
        </div>
        <p className="text-amber-800">
          This booking is marked paid but no <code>booking_payments</code> confirmation row exists.
          Verify in the Bookings module before issuing the GST invoice.
        </p>
      </div>
    );
  }

  return (
    <div className="mx-3 mb-2 md:mx-4 p-3 rounded-lg bg-green-50 border border-green-200 text-xs">
      <div className="flex items-center justify-between mb-2">
        <span className="flex items-center gap-1.5 font-medium text-green-900">
          <CheckCircle2 className="h-3.5 w-3.5 text-green-600" />
          Payment confirmed — cross-check before issuing GST invoice
        </span>
        {isFullyPaid ? (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-100 text-green-800 border border-green-300 font-medium">
            Fully paid
          </span>
        ) : (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 font-medium">
            Partial — {formatCurrency(totalConfirmed)} of {formatCurrency(totalAmount)}
          </span>
        )}
      </div>
      <div className="space-y-2">
        {confirmations.map((p) => {
          const txnDate = new Date(p.created_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
          const isRazorpay = !!p.razorpay_payment_id;
          return (
            <div key={p.id} className="rounded border border-green-200 bg-white/60 px-2.5 py-2 space-y-1.5">
              {/* Row 1: amount + mode */}
              <div className="flex items-center justify-between">
                <span className="font-semibold text-green-900 tabular-nums">{formatCurrency(p.amount)}</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-100 text-green-800 border border-green-200 font-medium">
                  {paymentModeLabel(p.payment_mode)}
                </span>
              </div>
              {isRazorpay ? (
                /* Razorpay payment detail */
                <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-[11px]">
                  <span className="text-muted-foreground">Txn ID</span>
                  <span className="font-mono text-green-800 break-all">{p.razorpay_payment_id}</span>
                  <span className="text-muted-foreground">Transacted on</span>
                  <span>{txnDate}</span>
                  {p.settled === true ? (
                    <>
                      <span className="text-muted-foreground">Settled to bank</span>
                      <span className="text-green-700 font-medium">
                        {p.settled_at ? new Date(p.settled_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "Yes"}
                      </span>
                      {p.settlement_utr && (
                        <>
                          <span className="text-muted-foreground">Bank UTR</span>
                          <span className="font-mono text-green-800">{p.settlement_utr}</span>
                        </>
                      )}
                    </>
                  ) : p.settled === false ? (
                    <>
                      <span className="text-muted-foreground">Settlement</span>
                      <span className="text-amber-700 font-medium">Pending — not yet settled to bank</span>
                    </>
                  ) : (
                    <>
                      <span className="text-muted-foreground">Settlement</span>
                      <span className="text-muted-foreground italic">Not synced yet</span>
                    </>
                  )}
                </div>
              ) : (
                /* Manual / offline payment detail */
                <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-[11px]">
                  <span className="text-muted-foreground">Date recorded</span>
                  <span>{txnDate}</span>
                  {p.payment_reference && (
                    <>
                      <span className="text-muted-foreground">Reference</span>
                      <span className="font-mono text-green-800">{p.payment_reference}</span>
                    </>
                  )}
                  {p.verification_notes && (
                    <>
                      <span className="text-muted-foreground">Notes</span>
                      <span className="text-green-900">{p.verification_notes}</span>
                    </>
                  )}
                </div>
              )}
              {p.screenshot_path && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-[11px] text-green-700 hover:text-green-900 underline underline-offset-2"
                  onClick={() => handleViewScreenshot(p.id, p.screenshot_path!)}
                  disabled={loadingScreenshotId === p.id}
                >
                  {loadingScreenshotId === p.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <ImageIcon className="h-3 w-3" />
                  )}
                  View payment screenshot
                </button>
              )}
            </div>
          );
        })}
      </div>

      {zoomedUrl && (
        <div
          className="fixed inset-0 z-[200] bg-black/80 flex flex-col items-center justify-center p-6 cursor-pointer"
          onClick={() => setZoomedUrl(null)}
        >
          <button
            className="absolute top-4 right-4 text-white/80 hover:text-white transition-colors"
            onClick={() => setZoomedUrl(null)}
          >
            <X className="h-8 w-8" />
          </button>
          <div className="bg-white rounded-2xl p-3 shadow-2xl max-w-[90vw] max-h-[85vh]" onClick={(e) => e.stopPropagation()}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={zoomedUrl}
              alt="UPI payment confirmation screenshot"
              className="max-w-[85vw] max-h-[80vh] object-contain rounded"
            />
          </div>
          <p className="text-white/40 text-xs mt-3">Tap anywhere to close</p>
        </div>
      )}
    </div>
  );
}

// ── Booking GST task row ─────────────────────────────────────────────────────

function BookingInboxLifecycleTracker({ state }: { state: BookingHandoffState }) {
  type StepStatus = "done" | "current" | "pending";
  const steps: { label: string; status: StepStatus }[] = [
    {
      label: "GST\nto issue",
      status: state === "gst_to_issue" ? "current" : "done",
    },
    {
      label: "Invoice\nsent",
      status:
        state === "ready_to_send" ? "current"
        : state === "complete" ? "done"
        : "pending",
    },
    {
      label: "Done",
      status: state === "complete" ? "done" : "pending",
    },
  ];

  return (
    <div className="col-span-2 pt-2 pb-0.5">
      <div className="text-[10px] font-medium text-muted-foreground uppercase tracking-wide mb-1.5">
        Direct GST — Booking
      </div>
      <div className="flex items-start">
        {steps.map((step, i) => (
          <Fragment key={step.label}>
            <div className="flex flex-col items-center" style={{ minWidth: 52 }}>
              <div
                className={`h-5 w-5 rounded-full flex items-center justify-center border-2 text-[10px] font-semibold ${
                  step.status === "done"
                    ? "bg-green-500 border-green-500 text-white"
                    : step.status === "current"
                    ? "bg-blue-500 border-blue-500 text-white"
                    : "border-gray-200 bg-white text-gray-300"
                }`}
              >
                {step.status === "done" ? <CheckCircle2 className="h-3 w-3" /> : String(i + 1)}
              </div>
              <div
                className={`text-[10px] mt-0.5 text-center leading-tight whitespace-pre-line ${
                  step.status === "done"
                    ? "text-green-700"
                    : step.status === "current"
                    ? "text-blue-700 font-medium"
                    : "text-muted-foreground opacity-50"
                }`}
              >
                {step.label}
              </div>
            </div>
            {i < steps.length - 1 && (
              <div
                className={`flex-1 h-0.5 mt-2.5 rounded-full ${
                  step.status === "done" ? "bg-green-300" : "bg-gray-100"
                }`}
              />
            )}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

function BookingInboxRowItem({
  row,
  expanded,
  sending,
  closing,
  resending,
  sentConfirmed,
  onToggle,
  onSend,
  onClose,
  onResend,
  onUploaded,
  onInvoiceUploaded,
  onCancelUpload,
  onVoided,
  onQueryChanged,
  currentUserRole,
}: {
  row: BookingInboxRow;
  expanded: boolean;
  sending: boolean;
  closing: boolean;
  resending: boolean;
  sentConfirmed: boolean;
  onToggle: () => void;
  onSend: () => void;
  onClose: () => void;
  onResend: () => void;
  onUploaded: () => void;
  onInvoiceUploaded: (info: { invoiceNumber: string; amount: number; emailedTo: string | null }) => void;
  onCancelUpload: () => void;
  onVoided: () => void;
  onQueryChanged: () => void;
  currentUserRole: string;
}) {
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [queryOpen, setQueryOpen] = useState(false);
  const [gstinEditing, setGstinEditing] = useState(false);
  const [gstinInput, setGstinInput] = useState("");
  const [gstinSaving, setGstinSaving] = useState(false);
  const [gstinError, setGstinError] = useState<string | null>(null);
  const [voiding, setVoiding] = useState(false);
  const [voidPromptOpen, setVoidPromptOpen] = useState(false);
  const [voidReasonInput, setVoidReasonInput] = useState("");

  const handleVoidConfirm = async () => {
    const reason = voidReasonInput.trim();
    if (!reason) return;
    setVoiding(true);
    try {
      const res = await fetch(`/api/booking-gst-tasks/${row.task_id}/void`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ void_reason: reason }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        toast.error(body.error || "Failed to void");
        return;
      }
      toast.success("Booking task voided — excluded from the open worklist");
      setVoidPromptOpen(false);
      setVoidReasonInput("");
      onVoided();
    } catch {
      toast.error("Failed to void — check your connection");
    } finally {
      setVoiding(false);
    }
  };

  const handleGstinSave = async () => {
    const val = gstinInput.trim().toUpperCase();
    if (!GSTIN_RE.test(val)) {
      setGstinError("Invalid GSTIN format (e.g. 29AABCU9603R1ZX)");
      return;
    }
    if (!row.lead_id) return;
    setGstinSaving(true);
    setGstinError(null);
    try {
      const res = await fetch(`/api/leads/${row.lead_id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gst_number: val }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error((body as { error?: string }).error || `HTTP ${res.status}`);
      }
      setGstinEditing(false);
      setGstinInput("");
      // Refresh inbox to pick up new GSTIN
      onUploaded();
    } catch (e) {
      setGstinError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setGstinSaving(false);
    }
  };

  const aging = row.aging_hours;
  const agingClass =
    aging >= AGING_ESCALATE_HOURS ? "text-red-700" : aging >= 24 ? "text-amber-700" : "text-muted-foreground";

  // A held row waits for an unpaid extra on the booking; it releases by itself once paid.
  const canUpload = row.handoff_state === "gst_to_issue" && !row.held_reason;
  const canSend = row.handoff_state === "ready_to_send" && !row.has_discrepancy;
  const canMarkDone = row.handoff_state === "ready_to_send";
  const hasUpload = row.latest_upload !== null;
  const isClosed = row.handoff_state === "complete";

  const partyName = row.customer_name ?? row.customer_email ?? "(walk-in)";

  return (
    <li className="hover:bg-muted/30 transition-colors rounded" data-statement-id={row.task_id}>
      <div className="p-3 md:p-4 grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 items-start">
        {/* Line 1: badge + party name */}
        <div className="min-w-0 flex items-baseline gap-2 flex-wrap">
          <span className={`text-[11px] px-2 py-0.5 rounded-full border flex-shrink-0 ${bucketBadgeClass(row.bucket as HandoffBucket, row.has_discrepancy)}`}>
            {bucketLabel(row.bucket as HandoffBucket)}
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground border border-muted-foreground/20 flex-shrink-0">
            <CalendarDays className="h-2.5 w-2.5" />
            Booking
          </span>
          {row.task_kind === "supplement" && (
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 flex-shrink-0">
              Supplement
            </span>
          )}
          <BookingPaymentPill confirmations={row.payment_confirmations} />
          <span className="font-medium text-sm truncate">{partyName}</span>
        </div>
        <div className="text-right">
          <div className="font-medium tabular-nums text-sm">{formatCurrency(row.statement_total_amount)}</div>
        </div>

        {/* Line 2: booking number + state + aging */}
        <div className="min-w-0 text-xs text-muted-foreground truncate">
          <span className="font-mono">{row.booking_number ?? "(no number)"}</span>
          {row.space_name && <span> · {row.space_name}</span>}
          {row.booking_date && <span> · {row.booking_date}</span>}
          <span> · {row.held_reason ? "On hold" : row.handoff_state === "gst_to_issue" ? "GST to issue" : row.handoff_state === "ready_to_send" ? "Ready to send" : "Complete"}</span>
        </div>
        <div className={`text-xs ${agingClass} text-right`}>
          {aging < 1 ? "just now" : aging < 24 ? `${aging}h ago` : `${Math.floor(aging / 24)}d ago`}
        </div>

        {row.held_reason && (
          <div className="col-span-2 text-xs rounded border border-amber-200 bg-amber-50 text-amber-800 px-2.5 py-1.5">
            {row.held_reason}. Collect it on{" "}
            <a className="underline font-medium" href={`/bookings/${row.booking_id}`}>the booking</a>; this row releases by itself once it is paid.
          </div>
        )}

        {/* Line 3: GSTIN + IRN pill */}
        <div className="col-span-2 flex items-center gap-1.5 flex-wrap text-[11px]">
          {row.customer_gstin ? (
            <span className="font-mono px-1.5 py-0.5 rounded bg-muted/60 text-muted-foreground" title="Customer GSTIN">
              {row.customer_gstin}
            </span>
          ) : gstinEditing ? (
            <span className="flex items-center gap-1 flex-wrap">
              <input
                autoFocus
                type="text"
                value={gstinInput}
                onChange={(e) => { setGstinInput(e.target.value.toUpperCase()); setGstinError(null); }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleGstinSave();
                  if (e.key === "Escape") { setGstinEditing(false); setGstinInput(""); setGstinError(null); }
                }}
                placeholder="29AABCU9603R1ZX"
                maxLength={15}
                className="font-mono text-[11px] px-1.5 py-0.5 rounded border focus:outline-none focus:ring-1 focus:ring-foreground/30 w-36 uppercase"
              />
              <button
                type="button"
                onClick={() => void handleGstinSave()}
                disabled={gstinSaving}
                className="inline-flex items-center gap-0.5 text-[11px] px-1.5 py-0.5 rounded bg-foreground text-background disabled:opacity-50"
              >
                {gstinSaving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                Save
              </button>
              <button
                type="button"
                onClick={() => { setGstinEditing(false); setGstinInput(""); setGstinError(null); }}
                className="text-[11px] px-1.5 py-0.5 rounded border hover:bg-muted"
              >
                Cancel
              </button>
              {gstinError && <span className="text-red-600 text-[11px]">{gstinError}</span>}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => row.lead_id && setGstinEditing(true)}
              disabled={!row.lead_id}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 disabled:opacity-40 disabled:cursor-not-allowed"
              title={row.lead_id ? "GSTIN missing — click to add" : "No lead linked to this booking"}
            >
              <Pencil className="h-2.5 w-2.5" />
              no GSTIN
            </button>
          )}
          <span
            className={`px-1.5 py-0.5 rounded border ${row.irn_required ? "bg-blue-50 text-blue-900 border-blue-200" : "bg-muted/60 text-muted-foreground border-transparent"}`}
            title={row.irn_required ? "A-series invoice + IRN required" : "B-series invoice, no IRN"}
          >
            {row.irn_required ? "IRN required" : "no IRN"}
          </span>
          {row.location_name && (
            <span className="text-muted-foreground">{row.location_name}</span>
          )}
        </div>

        {/* ── Billing address — accounts needs this to raise the Tally invoice ── */}
        {row.customer_address && (
          <div className="col-span-2 flex items-start gap-1 text-[11px] text-muted-foreground" title={row.customer_address}>
            <MapPin className="h-3 w-3 flex-shrink-0 mt-0.5" aria-hidden />
            <span className="truncate">{row.customer_address}</span>
          </div>
        )}

        {/* Lifecycle tracker */}
        <BookingInboxLifecycleTracker state={row.handoff_state} />

        {/* Booking usage details */}
        <div className="col-span-2 rounded-md bg-muted/40 border px-3 py-2 text-xs space-y-1.5">
          {/* Date + time */}
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            <span className="text-muted-foreground">Date</span>
            <span className="font-medium">
              {row.booking_date ? formatDate(row.booking_date) : "—"}
            </span>
            <span className="text-muted-foreground ml-auto sm:ml-0">Time</span>
            <span className="font-medium">
              {row.start_time && row.end_time
                ? `${row.start_time} – ${row.end_time}`
                : row.check_in_at && row.check_out_at
                  ? `${new Date(row.check_in_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })} – ${new Date(row.check_out_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}`
                  : "—"}
              {/* Real elapsed window, not `duration_hours` — that column stores "1"
                  as a billing day-unit for daily-priced spaces, so day passes
                  used to read "09:30 – 18:30 (1h)" here. */}
              {(row.start_time && row.end_time) || row.duration_hours != null ? (
                <span className="text-muted-foreground ml-1">
                  ({formatWindowHours(row.start_time, row.end_time, row.duration_hours)}h)
                </span>
              ) : null}
            </span>
          </div>

          {/* Charge breakup */}
          <table className="w-full text-xs">
            <tbody>
              <tr>
                <td className="text-muted-foreground py-0.5 pr-2">
                  {row.space_name ?? "Room charge"}
                  {row.pricing_model === "daily" ? " (day pass)" : ""}
                </td>
                <td className="text-right tabular-nums">{formatCurrency(row.base_amount)}</td>
              </tr>
              {row.addons.map((a) => (
                <tr key={a.id}>
                  <td className="text-muted-foreground py-0.5 pr-2">
                    {a.description}
                    {a.quantity > 1 && a.unit_label
                      ? ` × ${a.quantity} ${a.unit_label}`
                      : a.quantity > 1
                        ? ` × ${a.quantity}`
                        : ""}
                    <span className="block text-[10px]">
                      GST {formatCurrency(a.gst_amount)} @ {a.gst_rate}% · incl. {formatCurrency(a.total_with_gst)}
                    </span>
                  </td>
                  <td className="text-right tabular-nums">{formatCurrency(a.amount)}</td>
                </tr>
              ))}
              <tr className="border-t border-border/50">
                <td className="text-muted-foreground py-0.5 pr-2">GST ({row.gst_rate}%)</td>
                <td className="text-right tabular-nums">{formatCurrency(row.gst_amount)}</td>
              </tr>
              <tr>
                <td className="font-medium py-0.5 pr-2">Total</td>
                <td className="text-right tabular-nums font-semibold">{formatCurrency(row.statement_total_amount)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Discrepancy banner */}
        {row.has_discrepancy && row.discrepancy_reason && (
          <div className="col-span-2 text-xs text-red-700 flex items-start gap-1">
            <AlertCircle className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" aria-hidden />
            <span>{row.discrepancy_reason}</span>
          </div>
        )}
        {hasUpload && !canSend && (
          <div className="col-span-2 text-xs text-muted-foreground">
            Upload: <span className="font-mono">{row.latest_upload!.tally_invoice_number}</span>
          </div>
        )}

        {/* Actions */}
        <div className="col-span-2 flex items-center gap-1.5 flex-wrap justify-end pt-1">
          {/* Payment detail toggle — always available on booking rows */}
          <button
            type="button"
            onClick={() => setPaymentOpen(o => !o)}
            className={`inline-flex items-center gap-1 text-xs px-2 py-1 rounded border transition-colors mr-auto ${paymentOpen ? "bg-green-50 border-green-300 text-green-800" : "hover:bg-muted"}`}
            title="View payment confirmation details"
          >
            <IndianRupee className="h-3 w-3" />
            Payment
            {paymentOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
          <InboxQueryButton
            open={queryOpen}
            openCount={row.open_query_count}
            onToggle={() => setQueryOpen((v) => !v)}
            title="Raise or answer a question about this booking"
          />
          {row.lead_id && row.lead_id_proof_path && (
            <a
              href={`/api/leads/${row.lead_id}/id-proof`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border hover:bg-muted"
              title="Open the customer's KYC identity document"
            >
              <FileText className="h-3 w-3" />
              View KYC
            </a>
          )}
          {row.lead_id && !row.lead_id_proof_path && (
            <span
              className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border border-dashed text-muted-foreground cursor-default"
              title="No KYC document uploaded for this customer"
            >
              <FileText className="h-3 w-3" />
              No KYC
            </span>
          )}
          {hasUpload && (
            <a
              href={`/api/booking-gst-tasks/${row.task_id}/gst-invoice-pdf`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border hover:bg-muted"
              title="Open the uploaded GST tax invoice PDF"
            >
              <FileCheck className="h-3 w-3" />
              View GST
            </a>
          )}
          {canUpload && !isClosed && (
            <button
              type="button"
              onClick={onToggle}
              className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border hover:bg-muted"
              aria-expanded={expanded}
            >
              {expanded ? (
                <><ChevronUp className="h-3 w-3" /> Close</>
              ) : (
                <><Upload className="h-3 w-3" /> Upload <ChevronDown className="h-3 w-3" /></>
              )}
            </button>
          )}
          {canSend && (
            <ActionTip action={A.bookingSend}>
              <button
                type="button"
                onClick={onSend}
                disabled={sending}
                className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded bg-foreground text-background hover:opacity-90 disabled:opacity-50"
              >
                <SizeDot action={A.bookingSend} />
                {sending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                {sending ? "Sending…" : "Save & send"}
              </button>
            </ActionTip>
          )}
          {canMarkDone && (
            <ActionTip action={A.bookingMarkComplete}>
              <button
                type="button"
                onClick={onClose}
                disabled={closing}
                className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border hover:bg-muted disabled:opacity-50"
              >
                <SizeDot action={A.bookingMarkComplete} />
                {closing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                {closing ? "Closing…" : "Mark as done"}
              </button>
            </ActionTip>
          )}
          {isClosed && hasUpload && (
            <div className="flex flex-col items-end gap-0.5">
              <button
                type="button"
                onClick={onResend}
                disabled={resending}
                className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border hover:bg-muted disabled:opacity-50"
                title="Resend the GST invoice email to the customer"
              >
                {resending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                {resending ? "Sending…" : "Resend email"}
              </button>
              {sentConfirmed ? (
                <span className="text-[10px] text-green-700 flex items-center gap-0.5">
                  <Check className="h-3 w-3" /> Sent successfully
                </span>
              ) : row.gst_invoice_sent_at ? (
                <span className="text-[10px] text-muted-foreground">
                  Last sent: {new Date(row.gst_invoice_sent_at).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}
                </span>
              ) : null}
            </div>
          )}
          {currentUserRole === "admin" && !row.is_voided && !voidPromptOpen && (
            <ActionTip action={A.bookingVoid}>
              <button
                type="button"
                onClick={() => setVoidPromptOpen(true)}
                className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border border-red-200 text-red-700 hover:bg-red-50"
              >
                <X className="h-3 w-3" />
                Void
              </button>
            </ActionTip>
          )}
          {voidPromptOpen && (
            <div className="flex items-center gap-1.5 w-full">
              <input
                type="text"
                autoFocus
                value={voidReasonInput}
                onChange={(e) => setVoidReasonInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleVoidConfirm();
                  if (e.key === "Escape") { setVoidPromptOpen(false); setVoidReasonInput(""); }
                }}
                placeholder="Reason for voiding (required)…"
                className="flex-1 text-xs border rounded px-2 py-1 bg-background"
              />
              <button
                type="button"
                onClick={handleVoidConfirm}
                disabled={voiding || !voidReasonInput.trim()}
                className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 flex-shrink-0"
              >
                {voiding ? <Loader2 className="h-3 w-3 animate-spin" /> : "Confirm void"}
              </button>
              <button
                type="button"
                onClick={() => { setVoidPromptOpen(false); setVoidReasonInput(""); }}
                className="text-xs px-2 py-1 rounded border hover:bg-muted flex-shrink-0"
              >
                Cancel
              </button>
            </div>
          )}
          {row.is_voided && (
            <span
              className="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200"
              title={row.void_reason ? `Voided: ${row.void_reason}` : "Voided"}
            >
              Voided
            </span>
          )}
        </div>
      </div>

      {paymentOpen && (
        <BookingPaymentPanel confirmations={row.payment_confirmations} totalAmount={row.statement_total_amount} />
      )}

      {queryOpen && (
        <div className="mx-3 mb-2 md:mx-4 border-t pt-2">
          <QueryThreadPanel
            entityType="booking_gst_task"
            entityId={row.task_id}
            onChanged={onQueryChanged}
          />
        </div>
      )}

      {expanded && canUpload && (
        <BookingGstUploadForm
          taskId={row.task_id}
          bookingNumber={row.booking_number}
          spaceName={row.space_name}
          customerName={row.customer_name}
          customerGstin={row.customer_gstin}
          customerAddress={row.customer_address}
          totalAmount={row.statement_total_amount}
          irnRequired={row.irn_required}
          expectedSeries={row.expected_series ?? (row.irn_required ? "SDIPL-REG" : "SDIPL-UNREG")}
          expectedPrefix={row.expected_prefix ?? (row.irn_required ? "SD/A/" : "SD/B/")}
          onUploaded={onInvoiceUploaded}
          onCancel={onCancelUpload}
        />
      )}
    </li>
  );
}
