"use client";

import { cleanAddons } from "@/lib/recurring-addons";
import { canManageContracts, canManageProposals, canSendProposals } from "@/lib/contract-proposal-roles";
import { termStepRows } from "@/lib/escalation-cycle";
import { use, useState, useEffect, useCallback, useRef } from "react";
import { useCurrentUser } from "@/providers/current-user-provider";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowLeft,
  Download,
  Send,
  Eye,
  CheckCircle2,
  Ban,
  XCircle,
  Mail,
  AlertTriangle,
  Banknote,
  BadgeIndianRupee,
  Upload,
  X,
  Loader2,
  ChevronDown,
  FileText,
  ShieldCheck,
  ReceiptText,
  ScrollText,
  Pencil,
  Lock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/shared/loading-skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  PROPOSAL_STATUS_LABELS,
  PROPOSAL_STATUS_COLORS,
  PROPOSAL_EDITABLE_STATUSES,
  PROPOSAL_REVISABLE_STATUSES,
  KYC_DOCUMENTS,
  ENTITY_TYPE_LABELS,
} from "@/lib/constants";
import { formatDate, formatDateTime, formatCurrency } from "@/lib/utils";
import { ReportPaymentDialog } from "@/components/queries/report-payment-dialog";
import { EmailDocumentDialog } from "@/components/shared/email-document-dialog";
import { revisionBlockedReason } from "@/lib/proposal-revision";
import { ProposalForm } from "@/components/proposals/proposal-form";
import { ProposalLifecycle } from "@/components/proposals/proposal-lifecycle";
import { JourneyPanel } from "@/components/journey/journey-panel";
import { DepositRequestHistory } from "@/components/proposals/deposit-request-history";
import { partialDepositState, partialDepositWarning, type PartialDepositState } from "@/lib/deposit-activation";
import type { DepositPosition } from "@/lib/deposit-instalments";
import { BookingConfirmationDialog } from "@/components/proposals/booking-confirmation-dialog";
import { DepositWaiverGate } from "@/components/proposals/deposit-waiver-gate";
import { LeadDepositSummary } from "@/components/leads/lead-deposit-summary";
import { DepositPartsPanel } from "@/components/proposals/deposit-parts-panel";
import { CheckAccountingNoteButton } from "@/components/accounting/check-accounting-note-button";
import dynamic from "next/dynamic";

const CreateContractDialog = dynamic(
  () => import("@/components/contracts/create-contract-dialog").then(m => ({ default: m.CreateContractDialog })),
  { ssr: false }
);
import { toast } from "sonner";
import { toastSendResult } from "@/lib/toast-send-result";
import type { Proposal, Lead } from "@/types";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { NextStepBar } from "@/components/click-confidence/next-step-bar";
import { proposalNextStep } from "@/lib/click-confidence/proposal-next-step";
import { PROPOSAL_ACTIONS, canReviseProposal } from "@/lib/click-confidence/proposal-actions";
import { ActionFactsStrip, ActionTip } from "@/components/click-confidence/action-tip";
import { canRecordPayments } from "@/lib/constants";
import { composeProposalTerms, hasCommitmentTerms } from "@/lib/proposal-terms";
import { RECORD_COMMITMENT_TERMS_ROLES } from "@/lib/contract-commitment";
import { RecordCommitmentTermsDialog } from "@/components/proposals/record-commitment-terms-dialog";
import { WithdrawProposalDialog } from "@/components/proposals/withdraw-proposal-dialog";
import { canWithdrawProposal, isClosedForGood, withdrawBlockedReason } from "@/lib/proposal-withdraw";
import { paymentProofHref } from "@/lib/payment-proof-files";

function parseCcList(raw: string): string[] {
  return Array.from(new Set(raw.split(/[,;\s]+/).map((e) => e.trim()).filter(Boolean)));
}

const todayIst = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

export default function ProposalDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();
  const [proposal, setProposal] = useState<Proposal & { lead?: Lead } | null>(null);
  // Stepped fees inside the term, counted in months (a proposal has no dates yet).
  const proposalStepRows = proposal?.escalation_cycle_months && proposal.tenure_months
    ? termStepRows({
        baseRate: Number(proposal.subtotal),
        percent: Number(proposal.escalation_percentage ?? 0),
        cycleMonths: proposal.escalation_cycle_months,
        tenureMonths: proposal.tenure_months,
      })
    : [];
  const [loading, setLoading] = useState(true);
  const [editProposalOpen, setEditProposalOpen] = useState(false);
  const [reviseOpen, setReviseOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [rejecting, setRejecting] = useState(false);

  // Current user (rep) profile for PDF/email attribution
  const { user: currentUser } = useCurrentUser();
  const [recordTermsOpen, setRecordTermsOpen] = useState(false);

  // Service quotas for PDF rendering
  const [serviceQuotas, setServiceQuotas] = useState<{ name: string; unit_label: string; monthly_quota: number; overage_rate: number }[]>([]);

  // Email dialog state
  const [emailDialogOpen, setEmailDialogOpen] = useState(false);

  // Manual deposit payment dialog state
  const [manualPayDialogOpen, setManualPayDialogOpen] = useState(false);
  const [cancelLinkOpen, setCancelLinkOpen] = useState(false);
  const [cancelLinkReason, setCancelLinkReason] = useState("");
  const [cancellingLink, setCancellingLink] = useState(false);
  const [manualPayAmount, setManualPayAmount] = useState("");
  const [manualPayRef, setManualPayRef] = useState("");
  const [manualPayMedium, setManualPayMedium] = useState("");
  // True once any part of the deposit has been asked for or paid: the single-deposit controls stand down.
  const [depositPartsActive, setDepositPartsActive] = useState(false);
  // More than half of the deposit received in parts: contract activation is allowed, with a pending-balance warning.
  const [depositCollection, setDepositCollection] = useState<PartialDepositState | null>(null);
  const handleDepositPosition = useCallback((p: DepositPosition) => setDepositCollection(partialDepositState(p.required, p.paid)), []);
  // The GST invoice goes out in parallel with the deposit once the deposit has been asked for (not necessarily received).
  const depositRequested = !!proposal?.deposit_email_sent_at || depositPartsActive;
  const [manualPayNotes, setManualPayNotes] = useState("");
  const [manualPayFile, setManualPayFile] = useState<File | null>(null);
  const [manualPaySubmitting, setManualPaySubmitting] = useState(false);
  const [manualPayDate, setManualPayDate] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Manual recording of the monthly / pro-rata first invoice. Separate state
  // from the deposit's manualPay* above — both dialogs live on this page and
  // sharing state would let one dialog inherit the other's half-typed values.
  const [monthlyPayDialogOpen, setMonthlyPayDialogOpen] = useState(false);
  const [reportPiOpen, setReportPiOpen] = useState(false);
  const [reportDepositOpen, setReportDepositOpen] = useState(false);
  const [monthlyPayAmount, setMonthlyPayAmount] = useState("");
  const [monthlyPayRef, setMonthlyPayRef] = useState("");
  const [monthlyPayMedium, setMonthlyPayMedium] = useState("");
  const [monthlyPayNotes, setMonthlyPayNotes] = useState("");
  const [monthlyPayFile, setMonthlyPayFile] = useState<File | null>(null);
  const [monthlyPaySubmitting, setMonthlyPaySubmitting] = useState(false);
  const [monthlyPayDate, setMonthlyPayDate] = useState("");
  const monthlyPayFileInputRef = useRef<HTMLInputElement>(null);

  // Apply deposit credit dialog (admin/manager — deposit held from a prior contract)
  const [depositCreditOpen, setDepositCreditOpen] = useState(false);
  const [depositCreditAmount, setDepositCreditAmount] = useState("");
  const [depositCreditReason, setDepositCreditReason] = useState("");
  const [depositCreditProofFile, setDepositCreditProofFile] = useState<File | null>(null);
  const [depositCreditSubmitting, setDepositCreditSubmitting] = useState(false);
  const creditFileInputRef = useRef<HTMLInputElement>(null);

  // Deposit exception dialog (override the required deposit itself, for exceptions)
  const [depositExceptionOpen, setDepositExceptionOpen] = useState(false);
  const [depositExceptionDirection, setDepositExceptionDirection] = useState<"increase" | "decrease">("increase");
  const [depositExceptionAmount, setDepositExceptionAmount] = useState("");
  const [depositExceptionReason, setDepositExceptionReason] = useState("");
  const [depositExceptionProofFile, setDepositExceptionProofFile] = useState<File | null>(null);
  const [depositExceptionSubmitting, setDepositExceptionSubmitting] = useState(false);
  const exceptionFileInputRef = useRef<HTMLInputElement>(null);
  // Remove an entered exception (admin/manager, reason required)
  const [removeExceptionOpen, setRemoveExceptionOpen] = useState(false);
  const [removeExceptionReason, setRemoveExceptionReason] = useState("");
  const [removeExceptionSubmitting, setRemoveExceptionSubmitting] = useState(false);

  // Deposit email preview dialog
  const [depositEmailOpen, setDepositEmailOpen] = useState(false);
  const [depositEmailLoading, setDepositEmailLoading] = useState(false);
  const [depositEmailSending, setDepositEmailSending] = useState(false);
  const [depositEmailPreview, setDepositEmailPreview] = useState<{
    subject: string; html: string; to: string[]; deposit_link_url: string | null; amount: number; link_already_exists: boolean;
  } | null>(null);
  const [depositInternalNote, setDepositInternalNote] = useState("");
  const [depositCustomerMessage, setDepositCustomerMessage] = useState("");
  const [depositCc, setDepositCc] = useState("");
  const [depositDownloading, setDepositDownloading] = useState(false);
  const [depositNoteMissing, setDepositNoteMissing] = useState(false);
  const depositNoteRef = useRef<HTMLTextAreaElement>(null);
  const depositPreviewRefreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Booking confirmation dialog (accept flow)
  const [bookingConfirmOpen, setBookingConfirmOpen] = useState(false);

  // Create Contract dialog
  const [createContractOpen, setCreateContractOpen] = useState(false);

  // GST invoice preview dialog
  const [gstDialogOpen, setGstDialogOpen] = useState(false);
  const [gstDate, setGstDate] = useState<string>("");
  const [gstPreviewLoading, setGstPreviewLoading] = useState(false);
  const [gstSending, setGstSending] = useState(false);
  const [gstIsRevise, setGstIsRevise] = useState(false);
  const [gstCc, setGstCc] = useState("");
  const [gstPreview, setGstPreview] = useState<{
    subject: string; html: string; to: string[]; invoiceNumber: string | null;
    items: { description: string; qty: number; unit_price: number; amount: number }[];
    proratedSubtotal: number; taxAmount: number; totalAmount: number;
    daysRemaining: number; daysInMonth: number; prorationFactor: number;
    periodLabel: string; startLabel: string; endLabel: string;
    razorpayUrl: string | null; previous_occupation_start_date: string | null;
  } | null>(null);
  // Editable copy of the previewed line items — only sent to the server
  // (as items_override) once the staff member actually changes something,
  // so the untouched path keeps the normal auto-prorated PDF breakdown.
  const [gstItems, setGstItems] = useState<{ description: string; qty: number; unit_price: number }[]>([]);
  const [gstItemsDirty, setGstItemsDirty] = useState(false);
  const gstItemsTotal = gstItems.reduce((sum, i) => sum + (Number(i.qty) || 0) * (Number(i.unit_price) || 0), 0);
  // Live figures for the summary cards once the table has been edited —
  // mirrors calcGst() in src/lib/tax.ts so the displayed total matches what
  // send-invoice will actually charge.
  const gstLiveSubtotal = gstItemsDirty ? gstItemsTotal : (gstPreview?.proratedSubtotal ?? 0);
  const gstLiveTaxPct = Number(proposal?.tax_percentage || 18);
  const gstLiveTax = gstItemsDirty
    ? Math.round(gstLiveSubtotal * gstLiveTaxPct / 100 * 100) / 100
    : (gstPreview?.taxAmount ?? 0);
  const gstLiveTotal = gstItemsDirty
    ? Math.round((gstLiveSubtotal + gstLiveTax) * 100) / 100
    : (gstPreview?.totalAmount ?? 0);

  const updateGstItem = (index: number, field: "description" | "qty" | "unit_price", value: string | number) => {
    setGstItems((prev) => prev.map((it, i) => (i === index ? { ...it, [field]: value } : it)));
    setGstItemsDirty(true);
  };
  const addGstItem = () => {
    setGstItems((prev) => [...prev, { description: "", qty: 1, unit_price: 0 }]);
    setGstItemsDirty(true);
  };
  const removeGstItem = (index: number) => {
    setGstItems((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== index) : prev));
    setGstItemsDirty(true);
  };

  const fetchProposal = useCallback(async () => {
    setLoading(true);
    const res = await fetch(`/api/proposals/${id}`);
    if (res.ok) {
      const json = await res.json();
      const p = json.data || null;
      setProposal(p);

      // Auto-generate Razorpay payment link if not yet created
      if (p && !p.razorpay_payment_link_url && !["rejected", "superseded", "withdrawn"].includes(p.status)) {
        fetch(`/api/proposals/${id}/payment-link`, { method: "POST" })
          .then((r) => r.ok ? r.json() : null)
          .then((data) => {
            if (data?.razorpay_payment_link_url) {
              setProposal((prev) => prev ? { ...prev, ...data } : prev);
            }
          })
          .catch(() => {});
      }

      // Auto-generate the deposit Razorpay link (balance, net of any credit)
      // if not yet created, so it's visible here without requiring an
      // explicit send first.
      if (
        p &&
        !p.deposit_razorpay_link_url &&
        p.deposit_payment_status === "pending" &&
        ["sent", "viewed", "accepted"].includes(p.status)
      ) {
        fetch(`/api/proposals/${id}/deposit-payment-link`, { method: "POST" })
          .then((r) => r.ok ? r.json() : null)
          .then((data) => {
            if (data?.deposit_razorpay_link_url) {
              setProposal((prev) => prev ? { ...prev, ...data } : prev);
            }
          })
          .catch(() => {});
      }
    }
    setLoading(false);
  }, [id]);

  useEffect(() => {
    fetchProposal();

    // Fetch service quotas for this proposal to include in PDF
    fetch(`/api/proposals/${id}/service-quotas`)
      .then((r) => r.ok ? r.json() : null)
      .then((data) => {
        if (data?.data) setServiceQuotas(data.data);
      })
      .catch(() => {});
  }, [fetchProposal, id]);

  // Client-side navigations (e.g. from the contract page's "view payment
  // details" link) land here before the hash target has mounted, so the
  // browser's native #anchor scroll fires too early and silently no-ops.
  // Retry once loading finishes and the section has actually rendered.
  useEffect(() => {
    if (loading || !window.location.hash) return;
    const el = document.querySelector(window.location.hash);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [loading]);

  const handleDownloadPDF = async () => {
    if (!proposal) return;

    const preparedBy = currentUser?.full_name
      ? { name: currentUser.full_name, email: currentUser.email || undefined, phone: currentUser.phone || undefined }
      : undefined;

    // Dynamic import: jsPDF + autotable load only when the user clicks download.
    const { generateProposalPDF } = await import("@/lib/pdf-generator");
    const doc = generateProposalPDF(
      proposal,
      proposal.lead || undefined,
      { razorpayPaymentLink: proposal.razorpay_payment_link_url || undefined },
      preparedBy,
      serviceQuotas
    );
    doc.save(`${proposal.proposal_number}.pdf`);
  };

  const handleEmailProposal = () => {
    setEmailDialogOpen(true);
  };

  const handleUpdateStatus = async (status: string, label: string, rejectionReason?: string) => {
    const now = new Date().toISOString();
    const body: Record<string, unknown> = { status };

    if (status === "sent") body.sent_at = now;
    if (status === "viewed") body.viewed_at = now;
    if (status === "accepted") body.accepted_at = now;
    if (status === "rejected") {
      body.rejected_at = now;
      if (rejectionReason) body.rejection_reason = rejectionReason;
    }

    const res = await fetch(`/api/proposals/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (res.ok) {
      toast.success(`Proposal marked as ${label}`);
      fetchProposal();
    } else {
      const err = await res.json().catch(() => null);
      toast.error(err?.error || "Failed to update proposal status");
    }
  };

  const openManualPayDialog = () => {
    const expected = Math.max(0, Number(proposal?.security_deposit_amount || 0) + Number(proposal?.deposit_exception_amount || 0) - Number(proposal?.deposit_credit_amount || 0));
    setManualPayAmount(String(expected || ""));
    setManualPayRef("");
    setManualPayMedium("");
    setManualPayNotes("");
    setManualPayFile(null);
    setManualPayDate(todayIst());
    setManualPayDialogOpen(true);
  };

  const openDepositCreditDialog = () => {
    setDepositCreditAmount(String(proposal?.deposit_credit_amount || ""));
    setDepositCreditReason(proposal?.deposit_credit_reason || "");
    setDepositCreditProofFile(null);
    if (creditFileInputRef.current) creditFileInputRef.current.value = "";
    setDepositCreditOpen(true);
  };

  const submitDepositCredit = async () => {
    const amount = parseFloat(depositCreditAmount);
    if (isNaN(amount) || amount <= 0) {
      toast.error("Enter a valid credit amount");
      return;
    }
    if (!depositCreditReason.trim()) {
      toast.error("A reason is required — this is kept for audit");
      return;
    }
    if (!depositCreditProofFile) {
      toast.error("Proof of the held deposit is required");
      return;
    }
    setDepositCreditSubmitting(true);
    try {
      const formData = new FormData();
      formData.append("amount", String(amount));
      formData.append("reason", depositCreditReason.trim());
      formData.append("proof", depositCreditProofFile);

      const res = await fetch(`/api/proposals/${id}/deposit-credit`, {
        method: "POST",
        body: formData,
      });
      const json = await res.json().catch(() => null);
      if (res.ok) {
        toast.success("Deposit credit applied");
        setDepositCreditOpen(false);
        fetchProposal();
      } else {
        toast.error(json?.error || "Failed to apply deposit credit");
      }
    } catch {
      toast.error("Unexpected error applying deposit credit");
    } finally {
      setDepositCreditSubmitting(false);
    }
  };

  const openDepositExceptionDialog = () => {
    const existing = Number(proposal?.deposit_exception_amount || 0);
    setDepositExceptionDirection(existing < 0 ? "decrease" : "increase");
    setDepositExceptionAmount(existing ? String(Math.abs(existing)) : "");
    setDepositExceptionReason(proposal?.deposit_exception_reason || "");
    setDepositExceptionProofFile(null);
    if (exceptionFileInputRef.current) exceptionFileInputRef.current.value = "";
    setDepositExceptionOpen(true);
  };

  const canManage = canManageProposals(currentUser?.role);
  const canSend = canSendProposals(currentUser?.role);
  const canReduceDeposit = ["admin", "manager"].includes(currentUser?.role || "");

  const submitRemoveException = async () => {
    setRemoveExceptionSubmitting(true);
    try {
      const res = await fetch(`/api/proposals/${id}/deposit-exception`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: removeExceptionReason.trim() }),
      });
      const json = await res.json().catch(() => null);
      if (res.ok) {
        toast.success("Deposit exception removed");
        setRemoveExceptionOpen(false);
        setRemoveExceptionReason("");
        fetchProposal();
      } else {
        toast.error(json?.error || "Failed to remove the deposit exception");
      }
    } catch {
      toast.error("Unexpected error removing the deposit exception");
    } finally {
      setRemoveExceptionSubmitting(false);
    }
  };

  const submitDepositException = async () => {
    const magnitude = parseFloat(depositExceptionAmount);
    if (isNaN(magnitude) || magnitude <= 0) {
      toast.error("Enter a valid exception amount");
      return;
    }
    if (depositExceptionDirection === "decrease" && !canReduceDeposit) {
      toast.error("Only an admin or manager can reduce the required deposit");
      return;
    }
    if (!depositExceptionReason.trim()) {
      toast.error("A reason is required — this is kept for audit");
      return;
    }
    const signedAmount = depositExceptionDirection === "decrease" ? -magnitude : magnitude;
    setDepositExceptionSubmitting(true);
    try {
      const formData = new FormData();
      formData.append("amount", String(signedAmount));
      formData.append("reason", depositExceptionReason.trim());
      if (depositExceptionProofFile) formData.append("proof", depositExceptionProofFile);

      const res = await fetch(`/api/proposals/${id}/deposit-exception`, {
        method: "POST",
        body: formData,
      });
      const json = await res.json().catch(() => null);
      if (res.ok) {
        toast.success("Deposit exception applied");
        setDepositExceptionOpen(false);
        fetchProposal();
      } else {
        toast.error(json?.error || "Failed to apply deposit exception");
      }
    } catch {
      toast.error("Unexpected error applying deposit exception");
    } finally {
      setDepositExceptionSubmitting(false);
    }
  };

  // ── Deposit email preview + send ─────────────────────────────────────────
  const openDepositEmailDialog = async () => {
    setDepositEmailOpen(true);
    setDepositEmailPreview(null);
    setDepositInternalNote("");
    setDepositNoteMissing(false);
    setDepositCustomerMessage("");
    setDepositCc((proposal?.lead?.billing_emails || []).join(", "));
    setDepositEmailLoading(true);
    try {
      const res = await fetch(`/api/proposals/${id}/deposit-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preview: true }),
      });
      const json = await res.json();
      if (res.ok) {
        setDepositEmailPreview(json);
      } else {
        toast.error(json.error || "Failed to generate preview");
        setDepositEmailOpen(false);
      }
    } catch {
      toast.error("Unexpected error generating preview");
      setDepositEmailOpen(false);
    } finally {
      setDepositEmailLoading(false);
    }
  };

  // Re-renders the email HTML as the customer message is edited, so the
  // preview iframe reflects what will actually be sent. Debounced since it
  // fires on every keystroke; internal note is excluded on purpose — it's
  // never part of the email body, so it doesn't affect the preview.
  useEffect(() => {
    if (!depositEmailOpen || !depositEmailPreview) return;
    if (depositPreviewRefreshTimer.current) clearTimeout(depositPreviewRefreshTimer.current);
    depositPreviewRefreshTimer.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/proposals/${id}/deposit-link`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ preview: true, deposit_customer_message: depositCustomerMessage }),
        });
        const json = await res.json();
        if (res.ok) setDepositEmailPreview(json);
      } catch {
        // Preview refresh is best-effort — leave the last good preview showing.
      }
    }, 400);
    return () => {
      if (depositPreviewRefreshTimer.current) clearTimeout(depositPreviewRefreshTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [depositCustomerMessage, depositEmailOpen]);

  // The note is required before either action. The buttons stay enabled so
  // clicking one explains what's missing instead of doing nothing.
  const flagMissingDepositNote = () => {
    setDepositNoteMissing(true);
    depositNoteRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    depositNoteRef.current?.focus();
    toast.error("Add an internal note (at least 10 characters) so accounts can book this correctly");
  };

  const handleSendDepositEmail = async () => {
    if (depositInternalNote.trim().length < 10) {
      flagMissingDepositNote();
      return;
    }
    setDepositEmailSending(true);
    try {
      const ccList = parseCcList(depositCc);
      const res = await fetch(`/api/proposals/${id}/deposit-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deposit_internal_notes: depositInternalNote.trim(),
          deposit_customer_message: depositCustomerMessage.trim(),
          additional_cc: ccList,
        }),
      });
      const json = await res.json();
      if (res.ok) {
        const ccNote = json.cc?.length ? ` (cc ${json.cc.join(", ")})` : "";
        toast.success(`Deposit email sent to ${json.sent_to || "customer"}${ccNote}`);
        setDepositEmailOpen(false);
        rememberLeadBillingEmails(ccList);
        fetchProposal();
      } else {
        toast.error(json.error || "Failed to send deposit email");
      }
    } catch {
      toast.error("Unexpected error sending email");
    } finally {
      setDepositEmailSending(false);
    }
  };

  const handleDownloadDepositRequest = async () => {
    if (depositInternalNote.trim().length < 10) {
      flagMissingDepositNote();
      return;
    }
    setDepositDownloading(true);
    try {
      const res = await fetch(`/api/proposals/${id}/deposit-link`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "download",
          deposit_internal_notes: depositInternalNote.trim(),
          deposit_customer_message: depositCustomerMessage.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to prepare deposit request");
        return;
      }
      const { generateDepositRequestPDF } = await import("@/lib/deposit-request-pdf");
      const doc = await generateDepositRequestPDF(json);
      doc.save(`Security-Deposit-${json.proposal_number}.pdf`);
      toast.success("Deposit request downloaded — marked as sent, reminders start from today");
      setDepositEmailOpen(false);
      fetchProposal();
    } catch {
      toast.error("Unexpected error preparing the PDF");
    } finally {
      setDepositDownloading(false);
    }
  };

  // Same "ad hoc field pre-filled from a saved list" behaviour as the GST
  // invoice dialog: an edited CC list is remembered against the lead.
  const rememberLeadBillingEmails = (ccList: string[]) => {
    const existingCc = proposal?.lead?.billing_emails || [];
    const ccChanged = ccList.length !== existingCc.length || ccList.some((e) => !existingCc.includes(e));
    if (ccChanged && proposal?.lead_id) {
      fetch(`/api/leads/${proposal.lead_id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ billing_emails: ccList }),
      }).catch(() => {});
    }
  };

  // ── GST invoice preview + send ──────────────────────────────────────────
  const openGstDialog = (forRevise = false) => {
    const initialDate = forRevise && proposal?.occupation_start_date
      ? proposal.occupation_start_date
      : new Date().toISOString().slice(0, 10);
    setGstDate(initialDate);
    setGstPreview(null);
    setGstItems([]);
    setGstItemsDirty(false);
    setGstIsRevise(forRevise);
    setGstCc((proposal?.lead?.billing_emails || []).join(", "));
    setGstDialogOpen(true);
  };

  const refreshGstPreview = async () => {
    if (!gstDate || !/^\d{4}-\d{2}-\d{2}$/.test(gstDate)) {
      toast.error("Enter a valid date (YYYY-MM-DD)");
      return;
    }
    setGstPreviewLoading(true);
    try {
      const res = await fetch(`/api/proposals/${id}/send-invoice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ occupation_start_date: gstDate, preview: true }),
      });
      const json = await res.json();
      if (res.ok) {
        setGstPreview(json);
        setGstItems((json.items || []).map((i: { description: string; qty: number; unit_price: number }) => ({
          description: i.description, qty: i.qty, unit_price: i.unit_price,
        })));
        setGstItemsDirty(false);
      } else {
        toast.error(json.error || "Failed to generate preview");
      }
    } catch {
      toast.error("Unexpected error generating preview");
    } finally {
      setGstPreviewLoading(false);
    }
  };

  const handleSendGstInvoice = async () => {
    if (!gstDate) { toast.error("Date is required"); return; }
    const validGstItems = gstItems.filter((i) => i.description.trim() && Number(i.qty) > 0);
    if (gstItemsDirty && validGstItems.length === 0) {
      toast.error("Add at least one line item with a description and quantity");
      return;
    }
    setGstSending(true);
    try {
      const ccList = parseCcList(gstCc);
      const res = await fetch(`/api/proposals/${id}/send-invoice`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          occupation_start_date: gstDate,
          additionalCc: ccList,
          ...(gstItemsDirty ? { items_override: validGstItems } : {}),
        }),
      });
      const json = await res.json();
      if (res.ok) {
        const verb = json.is_revise ? "resent" : "sent";
        toastSendResult(
          json.warnings,
          json.prorationFactor < 1
            ? `Proforma invoice ${verb} (prorated: ${json.daysRemaining}/${json.daysInMonth} days = ₹${json.totalAmount.toLocaleString("en-IN")})`
            : `Proforma invoice ${verb}: ₹${json.totalAmount.toLocaleString("en-IN")}`,
        );
        setGstDialogOpen(false);

        rememberLeadBillingEmails(ccList);

        fetchProposal();
      } else {
        toast.error(json.error || "Failed to send invoice");
      }
    } catch {
      toast.error("Unexpected error sending invoice");
    } finally {
      setGstSending(false);
    }
  };

  const handleManualPaySubmit = async () => {
    if (!proposal) return;
    const amt = parseFloat(manualPayAmount);
    if (isNaN(amt) || amt <= 0) {
      toast.error("Please enter a valid payment amount");
      return;
    }
    if (manualPayNotes.trim().length < 10) {
      toast.error("Add an internal note (at least 10 characters) so accounts can book this correctly");
      return;
    }
    setManualPaySubmitting(true);
    try {
      const fd = new FormData();
      fd.append("amount", String(amt));
      if (manualPayRef.trim()) fd.append("reference", manualPayRef.trim());
      if (manualPayMedium) fd.append("payment_medium", manualPayMedium);
      if (manualPayNotes.trim()) fd.append("notes", manualPayNotes.trim());
      if (manualPayFile) fd.append("payment_proof", manualPayFile);
      fd.append("payment_date", manualPayDate);

      const res = await fetch(`/api/proposals/${id}/deposit-payment`, {
        method: "POST",
        body: fd,
      });
      const json = await res.json();
      if (res.ok) {
        toast.success(
          json.data && !json.data.complete
            ? `Receipt recorded. ₹${Number(json.data.balance).toLocaleString("en-IN")} stays due.`
            : "Deposit payment recorded. Confirmation email sent to customer."
        );
        setManualPayDialogOpen(false);
        fetchProposal();
      } else {
        toast.error(json.error || "Failed to record payment");
      }
    } catch {
      toast.error("Unexpected error recording payment");
    } finally {
      setManualPaySubmitting(false);
    }
  };

  const handleMonthlyPaySubmit = async () => {
    const amt = parseFloat(monthlyPayAmount);
    if (!amt || amt <= 0) {
      toast.error("Enter a valid amount.");
      return;
    }
    if (monthlyPayNotes.trim().length < 10) {
      toast.error("Add an internal note of at least 10 characters.");
      return;
    }
    setMonthlyPaySubmitting(true);
    try {
      const fd = new FormData();
      fd.append("amount", String(amt));
      if (monthlyPayRef.trim()) fd.append("reference", monthlyPayRef.trim());
      if (monthlyPayMedium) fd.append("payment_medium", monthlyPayMedium);
      if (monthlyPayNotes.trim()) fd.append("notes", monthlyPayNotes.trim());
      if (monthlyPayFile) fd.append("payment_proof", monthlyPayFile);
      fd.append("payment_date", monthlyPayDate);

      const res = await fetch(`/api/proposals/${id}/payment`, { method: "POST", body: fd });
      const json = await res.json();
      if (res.ok) {
        toast.success(
          !json.complete
            ? `Receipt recorded. ₹${Number(json.balance).toLocaleString("en-IN")} stays due.`
            : json.deposit_settled
              ? "Payment recorded. The linked contract can now be activated."
              : "Payment recorded. The security deposit is still outstanding."
        );
        setMonthlyPayDialogOpen(false);
        setMonthlyPayAmount("");
        setMonthlyPayRef("");
        setMonthlyPayMedium("");
        setMonthlyPayNotes("");
        setMonthlyPayFile(null);
        fetchProposal();
      } else {
        toast.error(json.error || "Failed to record payment");
      }
    } catch {
      toast.error("Unexpected error recording payment");
    } finally {
      setMonthlyPaySubmitting(false);
    }
  };

  const isExpired =
    proposal?.valid_until && new Date(proposal.valid_until) < new Date();

  const isZeroDeposit = Number(proposal?.security_deposit_months || 0) === 0;
  const waiverVerified = !!proposal?.deposit_waiver_verified_at;
  const needsWaiver = isZeroDeposit && !waiverVerified;

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-48" />
        <div className="grid grid-cols-2 gap-4 mt-8">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-12" />
          ))}
        </div>
      </div>
    );
  }

  if (!proposal) {
    return (
      <div className="text-center py-12">
        <h2 className="text-xl font-semibold">Proposal not found</h2>
        <Button
          variant="outline"
          className="mt-4"
          onClick={() => router.push("/proposals")}
        >
          Back to Proposals
        </Button>
      </div>
    );
  }

  const proposalNext = proposalNextStep({
    status: proposal.status,
    customer: proposal.lead?.company || [proposal.lead?.first_name, proposal.lead?.last_name].filter(Boolean).join(" ") || "The customer",
    createdAt: proposal.created_at,
    sentAt: proposal.sent_at ?? null,
    viewedAt: proposal.viewed_at ?? null,
    acceptedAt: proposal.accepted_at ?? null,
    rejectionReason: proposal.rejection_reason ?? null,
    supersededBy: proposal.superseded_by ?? null,
    withdrawalReason: proposal.withdrawal_reason ?? null,
    withdrawnRefundDue: proposal.withdrawn_refund_due ?? null,
    depositStatus: proposal.deposit_payment_status ?? null,
    depositToCollect:
      Number(proposal.security_deposit_amount || 0)
      - Number(proposal.deposit_credit_amount || 0)
      + Number(proposal.deposit_exception_amount || 0),
    depositRequestedAt: proposal.deposit_email_sent_at ?? (depositPartsActive ? proposal.sent_at ?? null : null),
    depositPaidAt: proposal.deposit_payment_received_at ?? null,
    firstInvoiceStatus: proposal.payment_status ?? null,
    firstInvoiceSentAt: proposal.pi_sent_at ?? null,
    firstInvoicePaidAt: proposal.payment_received_at ?? null,
    firstInvoiceReceived: proposal.first_payment?.received ?? null,
    firstInvoiceBalance: proposal.first_payment?.balance ?? null,
    contract: proposal.linked_contract
      ? { id: proposal.linked_contract.id, number: proposal.linked_contract.contract_number, createdAt: proposal.linked_contract.created_at }
      : null,
  });

  return (
    <div className="space-y-6">
      <PageBreadcrumb
        current={{ label: proposal.proposal_number }}
        fallbackParent={{ href: "/proposals", label: "Proposals" }}
      />
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => router.push(proposal?.lead_id ? `/leads/${proposal.lead_id}` : "/proposals")}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold font-mono">
                {proposal.proposal_number}
              </h1>
              <Badge
                variant="secondary"
                className={PROPOSAL_STATUS_COLORS[proposal.status]}
              >
                {PROPOSAL_STATUS_LABELS[proposal.status]}
              </Badge>
              {proposal.payment_status === "paid" && (
                <Badge variant="secondary" className="bg-green-100 text-green-800 border-green-300">
                  Paid
                </Badge>
              )}
              {proposal.payment_status === "pending" && proposal.razorpay_payment_link_url && (
                <Badge variant="secondary" className="bg-amber-100 text-amber-800 border-amber-300 animate-pulse">
                  Awaiting Payment
                </Badge>
              )}
            </div>
            <p className="text-sm text-muted-foreground">
              {proposal.title}
              {proposal.location && (
                <span className="ml-2 inline-flex items-center gap-1 text-xs bg-muted px-1.5 py-0.5 rounded">{proposal.location.name}</span>
              )}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {/* Status transition buttons */}
          {canManage && proposal.status === "draft" && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleUpdateStatus("sent", "Sent")}
            >
              <Send className="mr-2 h-4 w-4" />
              Mark as Sent
            </Button>
          )}
          {proposal.status === "sent" && (
            <div className="inline-flex items-center gap-1.5 text-xs text-muted-foreground border rounded px-3 py-1.5 bg-muted/30">
              <Eye className="h-3.5 w-3.5" />
              {proposal.viewed_at
                ? <span className="text-green-700 font-medium">Opened {formatDate(proposal.viewed_at)}</span>
                : <span>Waiting for customer to open email link</span>}
            </div>
          )}
          {canManage && (proposal.status === "sent" || proposal.status === "viewed") && (
            <>
              <ActionTip action={PROPOSAL_ACTIONS.accept}>
              <Button
                size="sm"
                className="bg-green-600 hover:bg-green-700 text-white"
                onClick={() => {
                  if (needsWaiver) {
                    toast.error("Admin OTP approval required before accepting. Complete the deposit waiver approval below.");
                    document.getElementById("deposit-waiver-gate")?.scrollIntoView({ behavior: "smooth" });
                    return;
                  }
                  setBookingConfirmOpen(true);
                }}
              >
                <CheckCircle2 className="mr-2 h-4 w-4" />
                Accept
              </Button>
              </ActionTip>
              <ActionTip action={PROPOSAL_ACTIONS.reject}>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => {
                  setRejectReason("");
                  setRejectOpen(true);
                }}
              >
                <XCircle className="mr-2 h-4 w-4" />
                Reject
              </Button>
              </ActionTip>
            </>
          )}
          {/* Smart Email dropdown ----------------------------------------- */}
          {canSend && !isClosedForGood(proposal.status) && (() => {
            const isActive = !["draft", "rejected"].includes(proposal.status);
            const hasDeposit = Number(proposal.security_deposit_months || 0) > 0;
            const depositPaid = proposal.deposit_payment_status === "paid";
            const depositPending = proposal.deposit_payment_status === "pending";
            const monthlyPaid = proposal.payment_status === "paid";
            const invoiceSentAlready = !!proposal.occupation_start_date;

            return (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm">
                    <Mail className="mr-2 h-4 w-4" />
                    Email
                    <ChevronDown className="ml-1 h-3.5 w-3.5 opacity-60" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  {/* ── Send Proposal ─────────────────────────────────── */}
                  <DropdownMenuItem
                    onClick={needsWaiver ? undefined : handleEmailProposal}
                    disabled={needsWaiver}
                  >
                    <FileText className="mr-2 h-4 w-4 shrink-0 text-muted-foreground" />
                    <div>
                      <p className="font-medium">Send Proposal</p>
                      <p className="text-xs text-muted-foreground">
                        {needsWaiver ? "Locked — admin OTP approval required" : "Proposal PDF · negotiation phase"}
                      </p>
                    </div>
                  </DropdownMenuItem>

                  {/* Only show payment-specific options once proposal is shared */}
                  {isActive && (hasDeposit || true) && (
                    <>
                      <DropdownMenuSeparator />

                      {/* ── Security Deposit ──────────────────────────── */}
                      {hasDeposit && (
                        depositPaid ? (
                          <DropdownMenuItem disabled className="opacity-50 cursor-default">
                            <ShieldCheck className="mr-2 h-4 w-4 shrink-0 text-green-600" />
                            <div>
                              <p className="font-medium flex items-center gap-1.5">
                                Security Deposit
                                <span className="text-[10px] font-semibold bg-green-100 text-green-700 px-1.5 py-0.5 rounded">PAID</span>
                              </p>
                              <p className="text-xs text-muted-foreground">Deposit received — no email needed</p>
                            </div>
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem
                            onClick={depositPending ? openDepositEmailDialog : undefined}
                            disabled={!depositPending}
                          >
                            <ShieldCheck className="mr-2 h-4 w-4 shrink-0 text-amber-600" />
                            <div>
                              <p className="font-medium">Security Deposit Request</p>
                              <p className="text-xs text-muted-foreground">
                                ₹{Number(proposal.security_deposit_amount || 0).toLocaleString("en-IN")} · Razorpay link included
                              </p>
                            </div>
                          </DropdownMenuItem>
                        )
                      )}

                      {/* ── GST Invoice ───────────────────────────────── */}
                      {monthlyPaid ? (
                        <DropdownMenuItem disabled className="opacity-50 cursor-default">
                          <ReceiptText className="mr-2 h-4 w-4 shrink-0 text-green-600" />
                          <div>
                            <p className="font-medium flex items-center gap-1.5">
                              Proforma Invoice
                              <span className="text-[10px] font-semibold bg-green-100 text-green-700 px-1.5 py-0.5 rounded">PAID</span>
                            </p>
                            <p className="text-xs text-muted-foreground">Monthly charge paid — no email needed</p>
                          </div>
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem
                          onClick={() => openGstDialog(invoiceSentAlready)}
                          disabled={hasDeposit && !depositPaid && !depositRequested}
                        >
                          <ReceiptText className="mr-2 h-4 w-4 shrink-0 text-blue-600" />
                          <div>
                            <p className="font-medium">
                              {invoiceSentAlready ? "Revise & Resend Proforma Invoice" : "Proforma Invoice — First Month"}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {hasDeposit && !depositPaid && !depositRequested
                                ? "Send the deposit request first"
                                : `₹${Number(proposal.total_amount).toLocaleString("en-IN")}/month · Prorated · PDF attached`}
                            </p>
                          </div>
                        </DropdownMenuItem>
                      )}
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            );
          })()}
          {canManage && (PROPOSAL_EDITABLE_STATUSES as readonly string[]).includes(proposal.status) && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setEditProposalOpen(true)}
            >
              <Pencil className="mr-2 h-4 w-4" />
              Edit
            </Button>
          )}
          {(PROPOSAL_REVISABLE_STATUSES as readonly string[]).includes(proposal.status) && !revisionBlockedReason({ ...proposal, deposit_parts_active: depositPartsActive }) && canReviseProposal(currentUser?.role) && (
            <ActionTip action={PROPOSAL_ACTIONS.revise}>
            <Button variant="outline" size="sm" onClick={() => setReviseOpen(true)}>
              <Pencil className="mr-2 h-4 w-4" />
              Revise
            </Button>
            </ActionTip>
          )}
          {canWithdrawProposal(currentUser?.role) && !isClosedForGood(proposal.status) && (
            <ActionTip action={PROPOSAL_ACTIONS.withdraw}>
            <Button
              variant="outline"
              size="sm"
              className="border-red-200 text-red-700 hover:bg-red-50"
              onClick={() => setWithdrawOpen(true)}
            >
              <Ban className="mr-2 h-4 w-4" />
              Withdraw
            </Button>
            </ActionTip>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={needsWaiver ? () => toast.error("Admin OTP approval required before downloading. Complete the deposit waiver approval first.") : handleDownloadPDF}
            disabled={needsWaiver}
            title={needsWaiver ? "Admin OTP approval required" : undefined}
          >
            <Download className="mr-2 h-4 w-4" />
            Download PDF
          </Button>
          {/* A contract already made from this proposal: lead with it, so nobody makes a second by mistake. */}
          {proposal.linked_contract && (
            <Button size="sm" variant="outline" className="border-primary text-primary hover:bg-primary/5" asChild>
              <Link href={`/contracts/${proposal.linked_contract.id}`}>
                <ScrollText className="mr-2 h-4 w-4" />
                Open {proposal.linked_contract.contract_number}
              </Link>
            </Button>
          )}
          {/* Create Contract — visible only when deposit is paid (or no deposit required).
              A proposal can carry more than one contract, so it stays, worded as a second one. */}
          {canManageContracts(currentUser?.role) && proposal.status === "accepted" &&
            (proposal.deposit_payment_status === "paid" || Number(proposal.security_deposit_months || 0) === 0) && (
            <ActionTip action={PROPOSAL_ACTIONS.createContract}>
            <Button
              size="sm"
              variant={proposal.linked_contract ? "ghost" : "outline"}
              className={proposal.linked_contract ? "text-muted-foreground" : "border-primary text-primary hover:bg-primary/5"}
              onClick={() => setCreateContractOpen(true)}
              title={proposal.linked_contract ? `${proposal.linked_contract.contract_number} was already made from this proposal. Use this only for a separate, second contract.` : undefined}
            >
              <ScrollText className="mr-2 h-4 w-4" />
              {proposal.linked_contract ? "Create another contract" : "Create Contract"}
            </Button>
            </ActionTip>
          )}
        </div>
      </div>

      {/* A superseded proposal already says so in its own card below. */}
      {proposal.status !== "superseded" && (
        <NextStepBar
          next={proposalNext}
        />
      )}

      {proposal.lead_id && (
        <JourneyPanel leadId={proposal.lead_id} proposalId={proposal.id} closed={proposal.status === "superseded" || !!proposalNext.stopped} />
      )}

      {/* Version notices. A sent proposal's terms are locked; changes go through a revision. */}
      {proposal.status === "superseded" && proposal.superseded_by && (
        <Card className="border-slate-300 bg-slate-50">
          <CardContent className="pt-6 text-sm text-slate-800">
            This proposal has been replaced by a newer revision, and its payment links are cancelled.{" "}
            <Link href={`/proposals/${proposal.superseded_by}`} className="font-medium text-primary hover:underline">
              Open the latest revision
            </Link>
          </CardContent>
        </Card>
      )}
      {proposal.status === "withdrawn" && (
        <Card className="border-zinc-300 bg-zinc-50">
          <CardContent className="pt-6 text-sm text-zinc-800 space-y-1">
            <p>
              <span className="font-medium">Withdrawn</span>
              {proposal.withdrawn_at ? ` on ${formatDateTime(proposal.withdrawn_at)}` : ""}. The offer stands cancelled, its
              payment links no longer work, and it can&apos;t be revived. Make a new proposal if the customer still wants the space.
            </p>
            {proposal.withdrawal_reason && <p className="text-zinc-600">Reason: {proposal.withdrawal_reason}</p>}
            {Number(proposal.withdrawn_refund_due || 0) > 0 && (
              <p className="font-medium text-red-700">
                Refund due: {formatCurrency(Number(proposal.withdrawn_refund_due))} was received on this proposal and must be refunded by Accounts.
              </p>
            )}
          </CardContent>
        </Card>
      )}
      {proposal.revision_of && proposal.status !== "superseded" && (
        <Card className="border-blue-200 bg-blue-50">
          <CardContent className="pt-6 text-sm text-blue-900">
            This is revision {proposal.revision_number ?? 2} of an earlier proposal.{" "}
            <Link href={`/proposals/${proposal.revision_of}`} className="font-medium hover:underline">
              View the previous version
            </Link>
          </CardContent>
        </Card>
      )}
      {(PROPOSAL_REVISABLE_STATUSES as readonly string[]).includes(proposal.status) && revisionBlockedReason({ ...proposal, deposit_parts_active: depositPartsActive }) && (
        <Card className="border-amber-200 bg-amber-50">
          <CardContent className="pt-6 text-sm text-amber-900">
            This proposal has been sent, so its terms are locked. {revisionBlockedReason({ ...proposal, deposit_parts_active: depositPartsActive })}
          </CardContent>
        </Card>
      )}

      {/* History: dates, references and reasons. What to do next is in the Customer journey panel above. */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Proposal history</CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          <ProposalLifecycle proposal={proposal} depositPartsRequested={depositPartsActive} />
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main Content */}
        <div className="lg:col-span-2 space-y-6">
          {/* Overview Card */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Overview</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                {proposal.lead && (
                  <>
                    <div>
                      <p className="text-muted-foreground text-xs">Lead</p>
                      <Link
                        href={`/leads/${proposal.lead.id}`}
                        className="text-primary hover:underline font-medium"
                      >
                        {proposal.lead.first_name} {proposal.lead.last_name}
                      </Link>
                    </div>
                    {proposal.lead.company && (
                      <div>
                        <p className="text-muted-foreground text-xs">Company</p>
                        <p>{proposal.lead.company}</p>
                      </div>
                    )}
                    {proposal.lead.email && (
                      <div>
                        <p className="text-muted-foreground text-xs">Email</p>
                        <p>{proposal.lead.email}</p>
                      </div>
                    )}
                    {(proposal.lead.phone || proposal.lead.mobile) && (
                      <div>
                        <p className="text-muted-foreground text-xs">Phone</p>
                        <p>{proposal.lead.phone || proposal.lead.mobile}</p>
                      </div>
                    )}
                  </>
                )}
              </div>
              <Separator className="my-4" />
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
                <div>
                  <p className="text-muted-foreground text-xs">Subtotal</p>
                  <p className="font-medium">{formatCurrency(proposal.subtotal)}</p>
                </div>
                <div>
                  <p className="text-muted-foreground text-xs">
                    Tax ({proposal.tax_percentage}%)
                  </p>
                  <p className="font-medium">
                    {formatCurrency(proposal.tax_amount)}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground text-xs">
                    Discount ({proposal.discount_percentage}%)
                  </p>
                  <p className="font-medium">
                    -{formatCurrency(proposal.discount_amount)}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground text-xs">Total</p>
                  <p className="font-bold text-lg">
                    {formatCurrency(proposal.total_amount)}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Line Items Table */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Line Items</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="rounded-md border overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/50">
                      <th className="px-4 py-3 text-left font-medium">
                        Description
                      </th>
                      <th className="px-4 py-3 text-right font-medium">Qty</th>
                      <th className="px-4 py-3 text-right font-medium">Unit</th>
                      <th className="px-4 py-3 text-right font-medium">
                        Unit Price
                      </th>
                      <th className="px-4 py-3 text-right font-medium">
                        Total
                      </th>
                      {proposal.items.some((i) => i.escalates !== undefined) && (
                        <th className="px-4 py-3 text-right font-medium">On renewal</th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {proposal.items.map((item, idx) => (
                      <tr key={idx} className="border-b">
                        <td className="px-4 py-3">{item.description}</td>
                        <td className="px-4 py-3 text-right">
                          {item.quantity}
                        </td>
                        <td className="px-4 py-3 text-right text-muted-foreground">
                          {item.unit || "—"}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {formatCurrency(item.unit_price)}
                        </td>
                        <td className="px-4 py-3 text-right font-medium">
                          {formatCurrency(item.total)}
                        </td>
                        {proposal.items.some((x) => x.escalates !== undefined) && (
                          <td className="px-4 py-3 text-right text-xs text-muted-foreground">
                            {item.escalates === false ? "Stays fixed" : "Escalates"}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {proposal.escalation_percentage != null && (
                <p className="mt-3 text-xs text-muted-foreground">
                  Escalation on the monthly fee: <span className="font-medium text-foreground">{Number(proposal.escalation_percentage)}%</span>{" "}
                  {proposalStepRows.length > 0
                    ? `every ${proposal.escalation_cycle_months} months, each step on the fee then in force.`
                    : "at each renewal."}
                </p>
              )}
              {proposalStepRows.length > 0 && (
                <table className="mt-1 text-xs">
                  <tbody>
                    {proposalStepRows.map((r) => (
                      <tr key={r.label}>
                        <td className="pr-4 py-0.5 text-muted-foreground">{r.label}</td>
                        <td className="py-0.5 font-medium tabular-nums">{formatCurrency(r.rate)} + GST / month</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {cleanAddons(proposal.recurring_addons).length > 0 && (
                <div className="mt-4 rounded-md border border-amber-200 bg-amber-50/50 p-3 space-y-2">
                  <p className="text-sm font-semibold">Recurring add-ons <span className="text-xs font-normal text-muted-foreground">(not escalated, outside the security deposit)</span></p>
                  {cleanAddons(proposal.recurring_addons).map((a, i) => (
                    <div key={i} className="flex justify-between text-sm">
                      <span>{a.description}</span>
                      <span className="tabular-nums">{formatCurrency(a.amount)} / month + GST</span>
                    </div>
                  ))}
                  <p className="text-xs text-muted-foreground">
                    They become recurring add-ons on the contract for its full term, and can be switched off or ended there.
                  </p>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Complimentary Services Offered (formerly Description) */}
          {proposal.description && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Complimentary Services Offered</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm whitespace-pre-wrap">
                  {proposal.description}
                </p>
              </CardContent>
            </Card>
          )}

          {/* Accepted before term / lock-in / notice were captured — a contract
              can't be created until the agreed terms are recorded. */}
          {!(PROPOSAL_EDITABLE_STATUSES as readonly string[]).includes(proposal.status) &&
            proposal.status !== "rejected" &&
            !isClosedForGood(proposal.status) &&
            !hasCommitmentTerms(proposal) && (
              <Card className="border-amber-200 bg-amber-50">
                <CardContent className="pt-6 text-sm text-amber-900 space-y-2">
                  <p className="font-medium">No agreed term, lock-in or notice period recorded</p>
                  <p className="text-xs">
                    This proposal predates these fields. A contract can&apos;t be created from it until the terms the
                    customer agreed are recorded.
                  </p>
                  {(RECORD_COMMITMENT_TERMS_ROLES as readonly string[]).includes(currentUser?.role || "") && (
                    <Button size="sm" variant="outline" onClick={() => setRecordTermsOpen(true)}>
                      Record agreed terms
                    </Button>
                  )}
                  <RecordCommitmentTermsDialog
                    proposalId={proposal.id}
                    proposalNumber={proposal.proposal_number}
                    open={recordTermsOpen}
                    onOpenChange={setRecordTermsOpen}
                    onRecorded={(terms) => setProposal((prev) => (prev ? { ...prev, ...terms } : prev))}
                  />
                </CardContent>
              </Card>
            )}

          {/* Terms & Conditions */}
          {composeProposalTerms(proposal) && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Terms & Conditions
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm whitespace-pre-wrap">
                  {composeProposalTerms(proposal)}
                </p>
              </CardContent>
            </Card>
          )}

          {/* Customer Notes (formerly Notes) */}
          {proposal.notes && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Customer Notes</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm whitespace-pre-wrap">{proposal.notes}</p>
              </CardContent>
            </Card>
          )}

          {/* KYC Documents Required */}
          {proposal.lead?.entity_type && KYC_DOCUMENTS[proposal.lead.entity_type] && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Documents Required — {ENTITY_TYPE_LABELS[proposal.lead.entity_type] || proposal.lead.entity_type}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="list-disc list-inside text-sm space-y-1 text-muted-foreground">
                  {KYC_DOCUMENTS[proposal.lead.entity_type].map((doc, idx) => (
                    <li key={idx}>{doc}</li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>

        {/* Sidebar */}
        <div className="space-y-4">
          {/* Security Deposit */}
          {Number(proposal.security_deposit_months) > 0 && (
            <Card id="security-deposit" className={proposal.deposit_payment_status === "paid" ? "border-green-200 bg-green-50" : "border-amber-200 bg-amber-50"}>
              <CardHeader className="pb-2">
                <CardTitle className={`text-base flex items-center gap-2 ${proposal.deposit_payment_status === "paid" ? "text-green-700" : "text-amber-700"}`}>
                  {proposal.deposit_payment_status !== "paid" && (
                    <span className="relative flex h-2.5 w-2.5 shrink-0">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75"></span>
                      <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-amber-500"></span>
                    </span>
                  )}
                  Security Deposit ({proposal.security_deposit_months} month{Number(proposal.security_deposit_months) > 1 ? "s" : ""})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className={proposal.deposit_payment_status === "paid" ? "text-green-700" : "text-amber-700"}>
                    {(Number(proposal.deposit_credit_amount || 0) > 0 || Number(proposal.deposit_exception_amount || 0) !== 0) ? "Required Deposit (pre-GST)" : "Amount (pre-GST)"}
                  </span>
                  <span className="font-semibold">₹{Number(proposal.security_deposit_amount || 0).toLocaleString("en-IN")}</span>
                </div>

                {Number(proposal.deposit_exception_amount || 0) !== 0 && (
                  <>
                    <div className="flex justify-between">
                      <span className={proposal.deposit_payment_status === "paid" ? "text-green-700" : "text-amber-700"}>Exception</span>
                      <span className="font-semibold">
                        {Number(proposal.deposit_exception_amount) > 0 ? "+" : "−"} ₹{Math.abs(Number(proposal.deposit_exception_amount)).toLocaleString("en-IN")}
                      </span>
                    </div>
                    {proposal.deposit_exception_reason && (
                      <p className="text-xs text-muted-foreground italic">{proposal.deposit_exception_reason}</p>
                    )}
                    {proposal.deposit_exception_proof_url && (
                      <a
                        href={paymentProofHref("exception", proposal.id)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`flex items-center gap-1.5 text-xs underline ${proposal.deposit_payment_status === "paid" ? "text-green-700" : "text-amber-700"}`}
                      >
                        <Upload className="h-3 w-3" />
                        View exception proof
                      </a>
                    )}
                    <div className={`flex justify-between pt-1.5 mt-1 border-t ${proposal.deposit_payment_status === "paid" ? "border-green-200" : "border-amber-200"}`}>
                      <span className={`font-medium ${proposal.deposit_payment_status === "paid" ? "text-green-700" : "text-amber-700"}`}>Adjusted Required Deposit</span>
                      <span className="font-bold">₹{Math.max(0, Number(proposal.security_deposit_amount || 0) + Number(proposal.deposit_exception_amount || 0)).toLocaleString("en-IN")}</span>
                    </div>
                  </>
                )}

                {Number(proposal.deposit_credit_amount || 0) > 0 && (
                  <>
                    <div className="flex justify-between">
                      <span className={proposal.deposit_payment_status === "paid" ? "text-green-700" : "text-amber-700"}>Credit Applied</span>
                      <span className="font-semibold">− ₹{Number(proposal.deposit_credit_amount).toLocaleString("en-IN")}</span>
                    </div>
                    {proposal.deposit_credit_reason && (
                      <p className="text-xs text-muted-foreground italic">{proposal.deposit_credit_reason}</p>
                    )}
                    {proposal.deposit_credit_proof_url && (
                      <a
                        href={paymentProofHref("credit", proposal.id)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`flex items-center gap-1.5 text-xs underline ${proposal.deposit_payment_status === "paid" ? "text-green-700" : "text-amber-700"}`}
                      >
                        <Upload className="h-3 w-3" />
                        View credit proof
                      </a>
                    )}
                  </>
                )}

                {(Number(proposal.deposit_credit_amount || 0) > 0 || Number(proposal.deposit_exception_amount || 0) !== 0) && (
                  <div className={`flex justify-between pt-1.5 mt-1 border-t ${proposal.deposit_payment_status === "paid" ? "border-green-200" : "border-amber-200"}`}>
                    <span className={`font-medium ${proposal.deposit_payment_status === "paid" ? "text-green-700" : "text-amber-700"}`}>Balance to Collect</span>
                    <span className="font-bold">₹{Math.max(0, Number(proposal.security_deposit_amount || 0) + Number(proposal.deposit_exception_amount || 0) - Number(proposal.deposit_credit_amount || 0)).toLocaleString("en-IN")}</span>
                  </div>
                )}

                {proposal.deposit_payment_status === "pending" && !depositPartsActive && (
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {["admin", "manager", "sales_rep"].includes(currentUser?.role || "") && (
                      <button
                        type="button"
                        onClick={openDepositCreditDialog}
                        className="text-xs text-amber-700 hover:text-amber-900 underline flex items-center gap-1"
                      >
                        <Pencil className="h-3 w-3" />
                        {Number(proposal.deposit_credit_amount || 0) > 0 ? "Edit deposit credit" : "Apply a held deposit credit"}
                      </button>
                    )}
                    {["admin", "manager", "sales_rep"].includes(currentUser?.role || "") && (
                      <button
                        type="button"
                        onClick={openDepositExceptionDialog}
                        className="text-xs text-amber-700 hover:text-amber-900 underline flex items-center gap-1"
                      >
                        <Pencil className="h-3 w-3" />
                        {Number(proposal.deposit_exception_amount || 0) !== 0 ? "Edit deposit exception" : "Apply a deposit exception"}
                      </button>
                    )}
                    {canReduceDeposit && Number(proposal.deposit_exception_amount || 0) !== 0 && (
                      <button
                        type="button"
                        onClick={() => { setRemoveExceptionReason(""); setRemoveExceptionOpen(true); }}
                        className="text-xs text-red-700 hover:text-red-900 underline flex items-center gap-1"
                      >
                        <X className="h-3 w-3" />
                        Remove deposit exception
                      </button>
                    )}
                  </div>
                )}

                {proposal.lead_id && (
                  <LeadDepositSummary leadId={proposal.lead_id} currentUserRole={currentUser?.role ?? undefined} />
                )}

                <DepositPartsPanel
                  proposalId={id}
                  proposalStatus={proposal.status}
                  depositPaymentStatus={proposal.deposit_payment_status}
                  userId={currentUser?.id ?? null}
                  role={currentUser?.role ?? null}
                  partyLabel={`${proposal.proposal_number} · security deposit`}
                  onChanged={fetchProposal}
                  onPartsActive={setDepositPartsActive}
                  onPosition={handleDepositPosition}
                />

                {proposal.deposit_payment_status === "paid" && (
                  <>
                    {proposal.deposit_payment_amount && (
                      <div className="flex justify-between">
                        <span className="text-green-700">Paid</span>
                        <span className="font-semibold text-green-800">₹{Number(proposal.deposit_payment_amount).toLocaleString("en-IN")}</span>
                      </div>
                    )}
                    {proposal.deposit_payment_reference && (
                      <div className="flex justify-between">
                        <span className="text-green-700">Reference / UTR</span>
                        <span className="font-mono text-xs text-green-800">{proposal.deposit_payment_reference}</span>
                      </div>
                    )}
                    {proposal.deposit_payment_received_at && (
                      <div className="flex justify-between">
                        <span className="text-green-700">Received</span>
                        <span className="text-green-800 text-xs">{formatDate(proposal.deposit_payment_received_at)}</span>
                      </div>
                    )}
                    {proposal.deposit_payment_recorded_by_user?.full_name ? (
                      <div className="flex justify-between">
                        <span className="text-green-700">Recorded by</span>
                        <span className="text-green-800 text-xs">{proposal.deposit_payment_recorded_by_user.full_name}</span>
                      </div>
                    ) : (
                      <div className="flex justify-between">
                        <span className="text-green-700">Recorded by</span>
                        <span className="text-green-800 text-xs italic">
                          {proposal.deposit_payment_reference?.startsWith("Legacy")
                            ? "Legacy import — no recorder on file"
                            : "No recorder on file"}
                        </span>
                      </div>
                    )}
                    {!proposal.deposit_payment_recorded_by_user?.full_name && proposal.deposit_internal_notes && (
                      <p className="text-xs text-green-700/80 italic">{proposal.deposit_internal_notes}</p>
                    )}
                    {proposal.deposit_payment_screenshot_url && (
                      <a
                        href={paymentProofHref("deposit", proposal.id)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1.5 text-xs text-green-700 underline mt-1"
                      >
                        <Upload className="h-3 w-3" />
                        View payment proof
                      </a>
                    )}
                  </>
                )}

                {proposal.deposit_payment_status === "pending" && !depositPartsActive && proposal.deposit_email_sent_at && (
                  <p className="text-xs text-amber-700/80">
                    Last sent: {formatDateTime(proposal.deposit_email_sent_at)}
                  </p>
                )}

                {canSend && proposal.deposit_payment_status === "pending" && !depositPartsActive && ["sent", "viewed", "accepted"].includes(proposal.status) && (
                  <div className="mt-2">
                  <ActionTip action={PROPOSAL_ACTIONS.depositEmail} block>
                  <Button
                    size="sm"
                    className="w-full"
                    onClick={openDepositEmailDialog}
                  >
                    <Mail className="mr-2 h-3.5 w-3.5" />
                    {proposal.deposit_email_sent_at ? "Preview & Resend Deposit Email" : "Preview & Send Deposit Email"}
                  </Button>
                  </ActionTip>
                  </div>
                )}

                {/* Manual payment recording. Had no role check of its own —
                    the API rejected the wrong roles, but the button was
                    visible to anyone who could open the proposal. */}
                {proposal.deposit_payment_status === "pending" &&
                  !depositPartsActive &&
                  ["sent", "viewed", "accepted"].includes(proposal.status) &&
                  canRecordPayments(currentUser?.role) && (
                  <div className="mt-1">
                  <ActionTip action={PROPOSAL_ACTIONS.recordBankTransfer} block>
                  <Button
                    size="sm"
                    variant="outline"
                    className="w-full border-amber-300 text-amber-800 hover:bg-amber-50"
                    onClick={openManualPayDialog}
                  >
                    <Banknote className="mr-2 h-3.5 w-3.5" />
                    Record Bank Transfer
                  </Button>
                  </ActionTip>
                  </div>
                )}
                {/* Everyone else tells accounts the customer says they paid; accounts check the bank and record it. */}
                {proposal.deposit_payment_status === "pending" &&
                  !depositPartsActive &&
                  ["sent", "viewed", "accepted"].includes(proposal.status) &&
                  !canRecordPayments(currentUser?.role) && (
                  <div className="mt-1">
                  <Button
                    size="sm"
                    variant="outline"
                    className="w-full border-teal-300 text-teal-700 hover:bg-teal-50"
                    title="The customer says they've paid the deposit outside the CRM — accounts will check the bank and record it"
                    onClick={() => setReportDepositOpen(true)}
                  >
                    <BadgeIndianRupee className="mr-2 h-3.5 w-3.5" />
                    Report paid
                  </Button>
                  </div>
                )}

                {proposal.deposit_razorpay_link_url && proposal.deposit_payment_status !== "paid" && !depositPartsActive && (() => {
                  const linkCreated = proposal.sent_at ? new Date(proposal.sent_at) : new Date();
                  const expiresAt = new Date(linkCreated.getTime() + 30 * 24 * 60 * 60 * 1000);
                  const now = new Date();
                  const daysLeft = Math.ceil((expiresAt.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));
                  const isExpired = daysLeft <= 0;

                  return (
                    <div className="mt-2 space-y-2">
                      <div className="flex justify-between text-xs">
                        <span className="text-amber-700">Created: {linkCreated.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" })}</span>
                        {isExpired ? (
                          <span className="text-red-600 font-semibold">Expired</span>
                        ) : (
                          <span className={daysLeft <= 7 ? "text-amber-600 font-semibold" : "text-amber-600"}>
                            {daysLeft} day{daysLeft !== 1 ? "s" : ""} remaining
                          </span>
                        )}
                      </div>
                      {!isExpired && (
                        <div className="flex items-center gap-2">
                          <input
                            readOnly
                            value={proposal.deposit_razorpay_link_url}
                            className="flex-1 text-xs font-mono bg-white border rounded px-2 py-1 text-amber-800"
                          />
                          <Button size="sm" variant="outline" className="text-xs h-7"
                            onClick={() => { navigator.clipboard.writeText(proposal.deposit_razorpay_link_url!); toast.success("Deposit link copied"); }}>
                            Copy
                          </Button>
                        </div>
                      )}

                      {/*
                        A deposit link stays payable until someone withdraws
                        it, so it outlives the deal it was raised for — and a
                        link on a rejected proposal is money that can arrive
                        for something nobody is going to deliver. Admin only,
                        same as cancelling a deposit top-up.
                      */}
                      {currentUser?.role === "admin" && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="w-full border-red-300 text-red-700 hover:bg-red-50"
                          onClick={() => { setCancelLinkReason(""); setCancelLinkOpen(true); }}
                        >
                          <XCircle className="mr-2 h-3.5 w-3.5" />
                          Cancel deposit link
                        </Button>
                      )}
                      {canManage && isExpired && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="w-full border-red-300 text-red-700 hover:bg-red-50"
                          onClick={async () => {
                            // A previously-recorded internal note carries over on a
                            // straight regeneration (the reason for the request hasn't
                            // changed); proposals with no note yet fall back to the
                            // Preview & Resend dialog, which collects one.
                            if (!proposal.deposit_internal_notes || proposal.deposit_internal_notes.trim().length < 10) {
                              openDepositEmailDialog();
                              return;
                            }
                            await fetch(`/api/proposals/${proposal.id}`, {
                              method: "PATCH",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ deposit_razorpay_link_id: null, deposit_razorpay_link_url: null }),
                            });
                            const res = await fetch(`/api/proposals/${proposal.id}/deposit-link`, {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({ deposit_internal_notes: proposal.deposit_internal_notes }),
                            });
                            if (res.ok) {
                              toast.success("New deposit link generated and sent");
                              fetchProposal();
                            } else {
                              toast.error("Failed to regenerate deposit link");
                            }
                          }}
                        >
                          Regenerate Expired Link
                        </Button>
                      )}
                    </div>
                  );
                })()}

                {["admin", "manager", "accounts", "sales_rep"].includes(currentUser?.role || "") && (
                  <DepositRequestHistory
                    proposalId={proposal.id}
                    refreshKey={`${proposal.updated_at}|${proposal.deposit_email_sent_at}`}
                  />
                )}
              </CardContent>
            </Card>
          )}

          {/* Monthly Charge — GST Invoice */}
          {proposal.status !== "draft" && proposal.status !== "rejected" && (() => {
            const depositRequired = Number(proposal.security_deposit_months || 0) > 0;
            const depositPaid = proposal.deposit_payment_status === "paid";
            const canSendInvoice = !depositRequired || depositPaid || depositRequested;
            const invoiceSent = !!proposal.occupation_start_date;

            return (
              <Card className={proposal.payment_status === "paid" ? "border-green-200 bg-green-50" : "border-blue-200 bg-blue-50"}>
                <CardHeader className="pb-2">
                  <CardTitle className={`text-base flex items-center gap-2 ${proposal.payment_status === "paid" ? "text-green-700" : "text-blue-700"}`}>
                    {canSendInvoice && proposal.payment_status !== "paid" && (
                      <span className="relative flex h-2.5 w-2.5 shrink-0">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75"></span>
                        <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-blue-500"></span>
                      </span>
                    )}
                    Monthly Charge — ₹{Number(proposal.total_amount).toLocaleString("en-IN")}/month
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-sm">
                  {/* Paid state */}
                  {proposal.payment_status === "paid" && proposal.payment_amount && (
                    <>
                      <div className="flex justify-between">
                        <span className="text-green-700">Paid</span>
                        <span className="font-semibold text-green-800">₹{Number(proposal.payment_amount).toLocaleString("en-IN")}</span>
                      </div>
                      {proposal.payment_reference && (
                        <div className="flex justify-between">
                          <span className="text-green-700">Reference</span>
                          <span className="font-mono text-xs text-green-800">{proposal.payment_reference}</span>
                        </div>
                      )}
                      {proposal.payment_medium && (
                        <div className="flex justify-between">
                          <span className="text-green-700">Mode</span>
                          <span className="text-xs uppercase text-green-800">{proposal.payment_medium}</span>
                        </div>
                      )}
                      {/* Only set by the manual route — makes a hand-recorded
                          payment distinguishable from a Razorpay-collected one. */}
                      {proposal.payment_recorded_by && (
                        <div className="flex items-start gap-1.5 rounded border border-green-200 bg-white/60 px-2 py-1.5 text-xs text-green-800">
                          <Banknote className="mt-0.5 h-3 w-3 shrink-0" />
                          <span>
                            Recorded manually
                            {proposal.payment_received_at && ` on ${formatDate(proposal.payment_received_at)}`}
                            {proposal.payment_screenshot_url && (
                              <>
                                {" · "}
                                <a
                                  href={paymentProofHref("proposal", proposal.id)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="underline"
                                >
                                  view proof
                                </a>
                              </>
                            )}
                          </span>
                        </div>
                      )}
                    </>
                  )}

                  {/* Invoice already sent */}
                  {invoiceSent && proposal.payment_status !== "paid" && (
                    <>
                      <div className="flex justify-between text-xs">
                        <span className="text-blue-700">Occupation from: {new Date(proposal.occupation_start_date + "T00:00:00").toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" })}</span>
                        <Badge variant="outline" className="text-[10px] border-blue-300 text-blue-700">Invoice Sent</Badge>
                      </div>
                      {proposal.razorpay_payment_link_url && (
                        <div className="flex items-center gap-2 mt-1">
                          <input readOnly value={proposal.razorpay_payment_link_url} className="flex-1 text-xs font-mono bg-white border rounded px-2 py-1 text-blue-800" />
                          <Button size="sm" variant="outline" className="text-xs h-7"
                            onClick={() => { navigator.clipboard.writeText(proposal.razorpay_payment_link_url!); toast.success("Payment link copied"); }}>
                            Copy
                          </Button>
                        </div>
                      )}
                      {canSend && (
                        <ActionTip action={PROPOSAL_ACTIONS.sendProforma} block>
                        <Button
                          size="sm"
                          variant="outline"
                          className="w-full border-blue-300 text-blue-700 hover:bg-blue-100"
                          onClick={() => openGstDialog(true)}
                        >
                          <Mail className="mr-2 h-3.5 w-3.5" />
                          Revise Start Date & Resend Invoice
                        </Button>
                        </ActionTip>
                      )}
                    </>
                  )}

                  {/* Monthly payment link — always visible once created, for sharing with customer */}
                  {!invoiceSent && proposal.payment_status !== "paid" && proposal.razorpay_payment_link_url && (
                    <div className="rounded bg-blue-50 border border-blue-200 p-2 space-y-1">
                      <p className="text-xs text-blue-700 font-medium">Monthly charge payment link</p>
                      <div className="flex items-center gap-2">
                        <input
                          readOnly
                          value={proposal.razorpay_payment_link_url}
                          className="flex-1 text-xs font-mono bg-white border rounded px-2 py-1 text-blue-800"
                        />
                        <Button size="sm" variant="outline" className="text-xs h-7 shrink-0"
                          onClick={() => { navigator.clipboard.writeText(proposal.razorpay_payment_link_url!); toast.success("Payment link copied"); }}>
                          Copy
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Send GST Invoice button */}
                  {canSend && !invoiceSent && proposal.payment_status !== "paid" && (
                    <>
                      {!canSendInvoice && (
                        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-2">
                          Send the security deposit request before sending the proforma invoice.
                        </p>
                      )}
                      {canSendInvoice && !depositPaid && depositCollection && (
                        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2">
                          {partialDepositWarning(depositCollection)}
                        </p>
                      )}
                      <ActionTip action={PROPOSAL_ACTIONS.sendProforma} block>
                      <Button
                        size="sm"
                        className="w-full"
                        disabled={!canSendInvoice}
                        onClick={() => openGstDialog(false)}
                      >
                        <Mail className="mr-2 h-3.5 w-3.5" />
                        Preview & Send Proforma Invoice
                      </Button>
                      </ActionTip>
                    </>
                  )}

                  {proposal.payment_status !== "paid" && !!proposal.first_payment?.received && (
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded px-3 py-2">
                      ₹{proposal.first_payment.received.toLocaleString("en-IN")} received · ₹{proposal.first_payment.balance.toLocaleString("en-IN")} still due
                    </p>
                  )}

                  {/* Manual record — for payments that never touch the Razorpay
                      link (NEFT, cheque, cash). Without this the only way past
                      the contract activation gate is the admin override. */}
                  {proposal.payment_status !== "paid" &&
                    canRecordPayments(currentUser?.role) && (
                      <ActionTip action={PROPOSAL_ACTIONS.recordPaymentReceived} block>
                      <Button
                        size="sm"
                        variant="outline"
                        className="w-full border-blue-300 text-blue-700 hover:bg-blue-100"
                        onClick={() => {
                          setMonthlyPayAmount(String(proposal.first_payment?.balance ?? proposal.total_amount ?? ""));
                          setMonthlyPayDate(todayIst());
                          setMonthlyPayDialogOpen(true);
                        }}
                      >
                        <Banknote className="mr-2 h-3.5 w-3.5" />
                        Record Payment Received
                      </Button>
                      </ActionTip>
                    )}
                  {/* Everyone else tells accounts the customer says they paid; accounts verify against the bank and record it. */}
                  {proposal.payment_status !== "paid" &&
                    !canRecordPayments(currentUser?.role) &&
                    proposal.pi_statement_id && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="w-full border-teal-300 text-teal-700 hover:bg-teal-50"
                        title="The customer says they've paid this proforma outside the CRM — accounts will check the bank and record it"
                        onClick={() => setReportPiOpen(true)}
                      >
                        <BadgeIndianRupee className="mr-2 h-3.5 w-3.5" />
                        Report paid
                      </Button>
                    )}
                </CardContent>
              </Card>
            );
          })()}

          {/* Proposal Details */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Proposal Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Status</span>
                <Badge
                  variant="secondary"
                  className={PROPOSAL_STATUS_COLORS[proposal.status]}
                >
                  {PROPOSAL_STATUS_LABELS[proposal.status]}
                </Badge>
              </div>
              {proposal.valid_until && (
                <>
                  <Separator />
                  <div className="flex justify-between items-center">
                    <span className="text-muted-foreground">Valid Until</span>
                    <div className="flex items-center gap-1.5">
                      {isExpired && (
                        <AlertTriangle className="h-3.5 w-3.5 text-orange-500" />
                      )}
                      <span className={isExpired ? "text-orange-600" : ""}>
                        {formatDate(proposal.valid_until)}
                      </span>
                    </div>
                  </div>
                </>
              )}
              <Separator />
              <div className="flex justify-between">
                <span className="text-muted-foreground">Created</span>
                <span>{formatDate(proposal.created_at)}</span>
              </div>
              <Separator />
              <div className="flex justify-between">
                <span className="text-muted-foreground">Updated</span>
                <span>{formatDate(proposal.updated_at)}</span>
              </div>
            </CardContent>
          </Card>

          {/* Deposit Waiver Gate — shown for zero-deposit proposals */}
          {isZeroDeposit && (
            <div id="deposit-waiver-gate">
              <DepositWaiverGate
                proposalId={proposal.id}
                proposalNumber={proposal.proposal_number}
                isVerified={waiverVerified}
                requestedAt={proposal.deposit_waiver_requested_at}
                verifiedByName={proposal.deposit_waiver_verified_by_user?.full_name}
                internalNotes={proposal.deposit_internal_notes}
                onVerified={fetchProposal}
              />
            </div>
          )}

          {/* Payment Details */}
          {proposal.payment_status === "paid" && (
            <Card className="border-green-200 bg-green-50">
              <CardHeader className="pb-2">
                <CardTitle className="text-base text-green-700">Payment Received</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1 text-sm">
                {proposal.payment_amount && (
                  <div className="flex justify-between">
                    <span className="text-green-700">Amount</span>
                    <span className="font-semibold text-green-800">₹{Number(proposal.payment_amount).toLocaleString("en-IN")}</span>
                  </div>
                )}
                {proposal.payment_reference && (
                  <div className="flex justify-between">
                    <span className="text-green-700">Reference</span>
                    <span className="font-mono text-xs text-green-800">{proposal.payment_reference}</span>
                  </div>
                )}
                {proposal.payment_received_at && (
                  <div className="flex justify-between">
                    <span className="text-green-700">Received</span>
                    <span className="text-green-800">{formatDate(proposal.payment_received_at)}</span>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* Rejection Reason */}
          {proposal.status === "rejected" && proposal.rejection_reason && (
            <Card className="border-red-200 bg-red-50">
              <CardHeader className="pb-2">
                <CardTitle className="text-base text-red-700">Rejection Reason</CardTitle>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-red-800 whitespace-pre-wrap">{proposal.rejection_reason}</p>
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      {/* Reject: the reason box also says what the click does. */}
      <Dialog open={rejectOpen} onOpenChange={(o) => { if (!rejecting) setRejectOpen(o); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <XCircle className="h-5 w-5 text-red-600" />
              Reject {proposal.proposal_number}?
            </DialogTitle>
          </DialogHeader>
          <ActionFactsStrip action={PROPOSAL_ACTIONS.reject} />
          <div className="space-y-1.5">
            <Label htmlFor="reject-reason">Reason for rejection</Label>
            <Textarea
              id="reject-reason"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              rows={3}
              autoFocus
            />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setRejectOpen(false)} disabled={rejecting}>Not now</Button>
            <Button
              variant="destructive"
              disabled={rejecting || !rejectReason.trim()}
              onClick={async () => {
                setRejecting(true);
                try {
                  await handleUpdateStatus("rejected", "Rejected", rejectReason.trim());
                  setRejectOpen(false);
                } finally {
                  setRejecting(false);
                }
              }}
            >
              {rejecting ? "Rejecting…" : `Reject ${proposal.proposal_number}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <WithdrawProposalDialog
        open={withdrawOpen}
        onOpenChange={setWithdrawOpen}
        proposalId={proposal.id}
        proposalNumber={proposal.proposal_number}
        blockedReason={withdrawBlockedReason({
          status: proposal.status,
          contracts: proposal.linked_contract ? [{ contract_number: proposal.linked_contract.contract_number, status: proposal.linked_contract.status }] : [],
        })}
        onWithdrawn={fetchProposal}
      />

      {/* Revise (sent proposal): creates PROP-xxxx-R2 and supersedes this one */}
      {reviseOpen && proposal.lead_id && (
        <ProposalForm
          leadId={proposal.lead_id}
          leadLocationId={proposal.location_id}
          open={reviseOpen}
          onOpenChange={setReviseOpen}
          onSuccess={fetchProposal}
          proposalId={proposal.id}
          initialProposal={proposal}
          revise
          onRevised={(revision) => router.push(`/proposals/${revision.id}`)}
        />
      )}

      {/* Edit Proposal Dialog */}
      {editProposalOpen && proposal.lead_id && (
        <ProposalForm
          leadId={proposal.lead_id}
          leadLocationId={proposal.location_id}
          open={editProposalOpen}
          onOpenChange={setEditProposalOpen}
          onSuccess={fetchProposal}
          proposalId={proposal.id}
          initialProposal={proposal}
        />
      )}

      {/* Booking Confirmation Dialog (accept flow) */}
      {bookingConfirmOpen && (
        <BookingConfirmationDialog
          open={bookingConfirmOpen}
          onOpenChange={setBookingConfirmOpen}
          proposal={proposal}
          onSuccess={fetchProposal}
        />
      )}

      {/* Create Contract Dialog */}
      {proposal.lead_id && createContractOpen && (
        <CreateContractDialog
          open={createContractOpen}
          onOpenChange={setCreateContractOpen}
          leadId={proposal.lead_id}
          defaultProposalId={proposal.id}
          onSuccess={() => {
            setCreateContractOpen(false);
            fetchProposal();
          }}
        />
      )}

      {/* Email Dialog */}
      <EmailDocumentDialog
        open={emailDialogOpen}
        onOpenChange={setEmailDialogOpen}
        documentType="proposal"
        documentId={proposal.id}
        documentNumber={proposal.proposal_number}
        leadEmail={proposal.lead?.email || undefined}
        leadPhone={proposal.lead?.phone || proposal.lead?.mobile || undefined}
        facts={PROPOSAL_ACTIONS.sendProposal}
        onGeneratePDF={async () => {
          // Negotiation-phase proposal — no deposit payment link included.
          // The deposit link is only sent after acceptance via the /accept route.
          const preparedBy = currentUser?.full_name
            ? { name: currentUser.full_name, email: currentUser.email || undefined, phone: currentUser.phone || undefined }
            : undefined;
          const { generateProposalPDF } = await import("@/lib/pdf-generator");
          const doc = generateProposalPDF(proposal, proposal.lead || undefined, undefined, preparedBy, serviceQuotas);
          return doc.output("datauristring").split(",")[1];
        }}
        onSuccess={fetchProposal}
      />

      {/* Deposit Email Preview Dialog */}
      <Dialog open={depositEmailOpen} onOpenChange={setDepositEmailOpen}>
        <DialogContent className="max-w-3xl max-h-[90dvh] overflow-hidden flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Mail className="h-5 w-5 text-primary" />
              Security Deposit Email Preview
            </DialogTitle>
            <p className="text-sm text-muted-foreground">
              {proposal.proposal_number} — Refundable deposit ₹{Number(proposal.security_deposit_amount || 0).toLocaleString("en-IN")}
            </p>
          </DialogHeader>
          {/* Everything between the title and the buttons scrolls, so the buttons stay on screen
              on a phone or a short laptop screen. */}
          <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1">
            <ActionFactsStrip action={PROPOSAL_ACTIONS.depositEmail} />

            {depositEmailLoading && (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                <span className="ml-2 text-sm text-muted-foreground">Loading preview…</span>
              </div>
            )}

            {depositEmailPreview && (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="space-y-0.5">
                    <p className="font-medium text-muted-foreground">To</p>
                    <p className="font-mono text-foreground">{depositEmailPreview.to.join(", ") || "—"}</p>
                  </div>
                  <div className="space-y-0.5">
                    <p className="font-medium text-muted-foreground">Subject</p>
                    <p className="font-medium text-foreground">{depositEmailPreview.subject}</p>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="dep-cc">CC (comma-separated)</Label>
                  <Input
                    id="dep-cc"
                    type="text"
                    placeholder="accounts@customer.com, cfo@customer.com"
                    value={depositCc}
                    onChange={(e) => setDepositCc(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">Pre-filled from the lead&apos;s saved billing contacts. Edited addresses are remembered for next time.</p>
                </div>

                {!depositEmailPreview.to.length && (
                  <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                    This lead has no email address, so the email can&apos;t be sent. Use <strong>Download</strong> to send the request manually.
                  </div>
                )}

                {depositEmailPreview.link_already_exists ? (
                  <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">
                    This proposal already has an active Razorpay deposit link — the existing link will be used.
                  </div>
                ) : (
                  <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    A new Razorpay payment link will be created and inserted into the email when you click <strong>Send Now</strong>.
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="dep-internal-note">
                    Internal Note (for Accounts) <span className="text-destructive">*</span>
                  </Label>
                  <Textarea
                    id="dep-internal-note"
                    ref={depositNoteRef}
                    value={depositInternalNote}
                    onChange={(e) => {
                      setDepositInternalNote(e.target.value);
                      if (e.target.value.trim().length >= 10) setDepositNoteMissing(false);
                    }}
                    placeholder="Why this deposit request exists — never shown to the customer"
                    rows={2}
                    aria-invalid={depositNoteMissing}
                    className={depositNoteMissing ? "border-destructive focus-visible:ring-destructive" : undefined}
                  />
                  <p className={`text-xs ${depositNoteMissing ? "text-destructive" : "text-muted-foreground"}`}>
                    Required before sending or downloading — at least 10 characters.
                  </p>
                  <CheckAccountingNoteButton
                    note={depositInternalNote}
                    accountingHead="Security Deposit"
                    context={`${proposal.proposal_number} — security deposit request`}
                  />
                </div>

                <div className="space-y-1.5 rounded-md border border-primary/40 bg-primary/5 p-2.5">
                  <Label htmlFor="dep-customer-message" className="text-primary">
                    Message to Customer <span className="font-normal text-muted-foreground">(optional)</span>
                  </Label>
                  <Textarea
                    id="dep-customer-message"
                    value={depositCustomerMessage}
                    onChange={(e) => setDepositCustomerMessage(e.target.value)}
                    placeholder="e.g. This covers the extra seat added from 24 Jun"
                    rows={2}
                    maxLength={500}
                  />
                  <p className="text-xs text-muted-foreground">Shown to the customer in the email, right below the greeting.</p>
                </div>

                <div className="shrink-0 overflow-auto rounded-md border bg-white p-1">
                  <iframe
                    title="Deposit email preview"
                    srcDoc={depositEmailPreview.html}
                    className="w-full h-[420px] border-0"
                    sandbox=""
                  />
                </div>
              </div>
            )}
          </div>

          {depositEmailPreview && (
            <div className="flex shrink-0 flex-wrap justify-end gap-2 pt-1">
              <Button variant="outline" onClick={() => setDepositEmailOpen(false)} disabled={depositEmailSending || depositDownloading}>
                Cancel
              </Button>
              <Button
                variant="outline"
                onClick={handleDownloadDepositRequest}
                disabled={depositEmailSending || depositDownloading}
                title="Creates the payment link, marks the deposit as requested and downloads a PDF to share manually — no email is sent"
              >
                {depositDownloading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
                {depositDownloading ? "Preparing…" : "Download"}
              </Button>
              <Button
                onClick={handleSendDepositEmail}
                disabled={depositEmailSending || depositDownloading || !depositEmailPreview.to.length}
                className="bg-primary hover:bg-primary/90"
              >
                {depositEmailSending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                <Send className="mr-2 h-4 w-4" />
                {depositEmailSending ? "Sending…" : "Send Now"}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* GST Invoice Preview Dialog */}
      <Dialog open={gstDialogOpen} onOpenChange={setGstDialogOpen}>
        <DialogContent className="max-w-3xl max-h-[90dvh] overflow-hidden flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Mail className="h-5 w-5 text-primary" />
              {gstIsRevise ? "Revise & Resend Proforma Invoice" : "Preview & Send Proforma Invoice"}
            </DialogTitle>
            <p className="text-sm text-muted-foreground">
              {proposal.proposal_number} — Monthly charge ₹{Number(proposal.total_amount).toLocaleString("en-IN")}
              {gstIsRevise && proposal.occupation_start_date && (
                <span className="ml-2 text-xs text-blue-600">
                  (currently set to {new Date(proposal.occupation_start_date + "T00:00:00").toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" })})
                </span>
              )}
            </p>
          </DialogHeader>
          {/* Everything between the title and the buttons scrolls, so the buttons stay on screen
              on a phone or a short laptop screen. */}
          <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1">
            <ActionFactsStrip action={PROPOSAL_ACTIONS.sendProforma} />

            <div className="flex flex-wrap items-end gap-2">
              <div className="flex-1 space-y-1.5">
                <Label htmlFor="gst-date">Occupation Start Date</Label>
                <Input
                  id="gst-date"
                  type="date"
                  value={gstDate}
                  onChange={(e) => { setGstDate(e.target.value); setGstPreview(null); }}
                />
                <p className="text-xs text-muted-foreground">The invoice is prorated from this date to month-end.</p>
              </div>
              <Button
                variant="outline"
                onClick={refreshGstPreview}
                disabled={gstPreviewLoading || !gstDate}
              >
                {gstPreviewLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {gstPreview ? "Refresh Preview" : "Generate Preview"}
              </Button>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="gst-cc">CC (comma-separated)</Label>
              <Input
                id="gst-cc"
                type="text"
                placeholder="accounts@customer.com, cfo@customer.com"
                value={gstCc}
                onChange={(e) => setGstCc(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">Pre-filled from the lead&apos;s saved billing contacts. Edited addresses are remembered for next time.</p>
            </div>

            {gstPreviewLoading && !gstPreview && (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                <span className="ml-2 text-sm text-muted-foreground">Calculating…</span>
              </div>
            )}

            {gstPreview && (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
                  <div className="rounded-md border bg-muted/30 px-3 py-2">
                    <p className="text-muted-foreground">Invoice No.</p>
                    <p className="font-mono font-semibold text-foreground">{gstPreview.invoiceNumber || "Assigned on send"}</p>
                  </div>
                  <div className="rounded-md border bg-muted/30 px-3 py-2">
                    <p className="text-muted-foreground">Period</p>
                    <p className="font-semibold text-foreground">{gstPreview.daysRemaining}/{gstPreview.daysInMonth} days</p>
                  </div>
                  <div className="rounded-md border bg-muted/30 px-3 py-2">
                    <p className="text-muted-foreground">Subtotal{gstItemsDirty && " (edited)"}</p>
                    <p className="font-semibold text-foreground">₹{gstLiveSubtotal.toLocaleString("en-IN")}</p>
                  </div>
                  <div className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2">
                    <p className="text-muted-foreground">Total Payable{gstItemsDirty && " (edited)"}</p>
                    <p className="font-bold text-primary">₹{gstLiveTotal.toLocaleString("en-IN")}</p>
                  </div>
                </div>

                {/* Editable line items — amount override / added-removed lines.
                    Untouched, these mirror the auto-prorated proposal items;
                    edited, they're sent as items_override on Send. */}
                <div className="rounded-md border">
                  <div className="grid grid-cols-12 gap-2 px-3 py-1.5 text-[11px] font-medium text-muted-foreground border-b bg-muted/30">
                    <div className="col-span-6">Description</div>
                    <div className="col-span-2">Qty</div>
                    <div className="col-span-3">Rate</div>
                    <div className="col-span-1" />
                  </div>
                  <div className="divide-y">
                    {gstItems.map((item, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-2 px-3 py-1.5 items-center">
                        <Input
                          className="col-span-6 h-7 text-xs"
                          value={item.description}
                          onChange={(e) => updateGstItem(idx, "description", e.target.value)}
                        />
                        <Input
                          className="col-span-2 h-7 text-xs"
                          type="number"
                          min="0"
                          step="1"
                          value={item.qty}
                          onChange={(e) => updateGstItem(idx, "qty", Number(e.target.value) || 0)}
                        />
                        <Input
                          className="col-span-3 h-7 text-xs"
                          type="number"
                          min="0"
                          step="0.01"
                          value={item.unit_price}
                          onChange={(e) => updateGstItem(idx, "unit_price", Number(e.target.value) || 0)}
                        />
                        <button
                          type="button"
                          className="col-span-1 flex justify-center text-muted-foreground hover:text-destructive disabled:opacity-30"
                          onClick={() => removeGstItem(idx)}
                          disabled={gstItems.length <= 1}
                          title="Remove line"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="flex items-center justify-between px-3 py-1.5 border-t bg-muted/10">
                    <button type="button" className="text-xs text-primary hover:underline" onClick={addGstItem}>
                      + Add line
                    </button>
                    <span className="text-xs text-muted-foreground">
                      Line total: ₹{gstItemsTotal.toLocaleString("en-IN")}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="space-y-0.5">
                    <p className="font-medium text-muted-foreground">To</p>
                    <p className="font-mono text-foreground">{gstPreview.to.join(", ") || "—"}</p>
                  </div>
                  <div className="space-y-0.5">
                    <p className="font-medium text-muted-foreground">Subject</p>
                    <p className="font-medium text-foreground truncate">{gstPreview.subject}</p>
                  </div>
                </div>

                {gstIsRevise && (
                  <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    <strong>Revise & Resend:</strong> This will cancel the previously sent payment link and void that invoice, then issue a new proforma invoice number and send a fresh email (with the new PDF) to the customer.
                  </div>
                )}

                <div className="shrink-0 overflow-auto rounded-md border bg-white p-1">
                  <iframe
                    title="Proforma invoice email preview"
                    srcDoc={gstPreview.html}
                    className="w-full h-[400px] border-0"
                    sandbox=""
                  />
                </div>
              </div>
            )}
          </div>

          {gstPreview && (
            <div className="flex shrink-0 flex-wrap justify-end gap-2 pt-1">
              <Button variant="outline" onClick={() => setGstDialogOpen(false)} disabled={gstSending}>
                Cancel
              </Button>
              <Button
                onClick={handleSendGstInvoice}
                disabled={gstSending || !gstPreview.to.length}
                className="bg-primary hover:bg-primary/90"
              >
                {gstSending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                <Send className="mr-2 h-4 w-4" />
                {gstSending ? "Sending…" : gstIsRevise ? "Resend Invoice" : "Send Invoice"}
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Manual Deposit Payment Dialog */}
      <Dialog open={cancelLinkOpen} onOpenChange={(o) => !o && setCancelLinkOpen(false)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Cancel deposit payment link</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              The link stops working for the customer and this proposal drops out of deposit
              follow-up. It does <span className="font-medium">not</span> waive the deposit — if it
              is genuinely no longer owed, use a waiver or a carried-forward credit instead.
            </p>
            <div className="space-y-1">
              <Label className="text-xs">Why are you withdrawing it?</Label>
              <Textarea
                rows={3}
                value={cancelLinkReason}
                onChange={(e) => setCancelLinkReason(e.target.value)}
                placeholder="e.g. deal lost, customer moved to a different plan, link raised in error"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelLinkOpen(false)} disabled={cancellingLink}>
              Keep the link
            </Button>
            <Button
              variant="destructive"
              disabled={cancellingLink || !cancelLinkReason.trim()}
              onClick={async () => {
                setCancellingLink(true);
                try {
                  const res = await fetch(`/api/proposals/${id}/deposit-link/cancel`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ reason: cancelLinkReason.trim() }),
                  });
                  const json = await res.json().catch(() => ({}));
                  if (!res.ok) throw new Error(json.error || "Could not cancel the link");
                  toast.success("Deposit link cancelled");
                  setCancelLinkOpen(false);
                  fetchProposal();
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : "Could not cancel the link");
                } finally {
                  setCancellingLink(false);
                }
              }}
            >
              {cancellingLink && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
              Cancel the link
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={manualPayDialogOpen} onOpenChange={setManualPayDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Banknote className="h-5 w-5 text-amber-600" />
              Record Bank Transfer Payment
            </DialogTitle>
            <p className="text-sm text-muted-foreground">{proposal.proposal_number} — Security Deposit</p>
          </DialogHeader>
          <ActionFactsStrip action={PROPOSAL_ACTIONS.recordBankTransfer} />

          <div className="space-y-4">
            {(() => {
              const expectedAmt = Math.max(0, Number(proposal.security_deposit_amount || 0) + Number(proposal.deposit_exception_amount || 0) - Number(proposal.deposit_credit_amount || 0));
              const enteredAmt = parseFloat(manualPayAmount) || 0;
              return (
                <div className="space-y-1.5">
                  <Label htmlFor="mp-amount">Amount Received (₹) <span className="text-destructive">*</span></Label>
                  <Input
                    id="mp-amount"
                    type="number"
                    min={0}
                    step={0.01}
                    value={manualPayAmount}
                    onChange={(e) => setManualPayAmount(e.target.value)}
                    placeholder="e.g. 22000"
                  />
                  <p className="text-xs text-muted-foreground">
                    Expected deposit: ₹{expectedAmt.toLocaleString("en-IN")}
                  </p>
                  {enteredAmt > 0 && enteredAmt < expectedAmt && (
                    <p className="text-xs text-amber-800">
                      Part receipt: ₹{(expectedAmt - enteredAmt).toLocaleString("en-IN")} will stay due.
                    </p>
                  )}
                </div>
              );
            })()}

              <div className="space-y-1.5">
                <Label htmlFor="mp-date">Date received in bank</Label>
                <Input id="mp-date" type="date" max={todayIst()} value={manualPayDate} onChange={(e) => setManualPayDate(e.target.value)} />
              </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="mp-medium">Payment Mode</Label>
                <select
                  id="mp-medium"
                  value={manualPayMedium}
                  onChange={(e) => setManualPayMedium(e.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm"
                >
                  <option value="">Select mode</option>
                  <option value="neft">NEFT</option>
                  <option value="rtgs">RTGS</option>
                  <option value="upi">UPI</option>
                  <option value="cheque">Cheque</option>
                  <option value="cash">Cash</option>
                  <option value="razorpay">Razorpay</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mp-ref">Reference / UTR</Label>
                <Input
                  id="mp-ref"
                  value={manualPayRef}
                  onChange={(e) => setManualPayRef(e.target.value)}
                  placeholder="UTR or transaction ID"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="mp-notes">
                Internal Note (for Accounts) <span className="text-destructive">*</span>
              </Label>
              <Textarea
                id="mp-notes"
                value={manualPayNotes}
                onChange={(e) => setManualPayNotes(e.target.value)}
                placeholder="Why this deposit exists / context for booking it — never shown to the customer"
                rows={2}
              />
              <CheckAccountingNoteButton
                note={manualPayNotes}
                accountingHead="Security Deposit"
                context={`${proposal.proposal_number} — security deposit`}
              />
            </div>

            <div className="space-y-1.5">
              <Label>Payment Proof (screenshot / PDF)</Label>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,application/pdf"
                className="hidden"
                onChange={(e) => setManualPayFile(e.target.files?.[0] || null)}
              />
              {manualPayFile ? (
                <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                  <span className="truncate text-muted-foreground">{manualPayFile.name}</span>
                  <button
                    type="button"
                    onClick={() => { setManualPayFile(null); if (fileInputRef.current) fileInputRef.current.value = ""; }}
                    className="ml-2 text-muted-foreground hover:text-destructive"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload className="mr-2 h-4 w-4" />
                  Upload proof of payment
                </Button>
              )}
              <p className="text-xs text-muted-foreground">Optional — JPEG, PNG or PDF, max 10 MB</p>
            </div>

            <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">
              A confirmation email will automatically be sent to the customer once you save.
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <Button
                variant="outline"
                onClick={() => setManualPayDialogOpen(false)}
                disabled={manualPaySubmitting}
              >
                Cancel
              </Button>
              <Button
                onClick={handleManualPaySubmit}
                disabled={manualPaySubmitting || manualPayNotes.trim().length < 10}
                className="bg-amber-600 hover:bg-amber-700 text-white"
              >
                {manualPaySubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {manualPaySubmitting ? "Saving…" : "Record Receipt & Notify Customer"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ReportPaymentDialog
        open={reportDepositOpen}
        onOpenChange={setReportDepositOpen}
        entityType="proposal_deposit"
        entityId={proposal?.id ?? null}
        partyLabel={`${proposal?.lead?.company || [proposal?.lead?.first_name, proposal?.lead?.last_name].filter(Boolean).join(" ")} · ${proposal?.proposal_number} · security deposit`}
        suggestedAmount={
          proposal
            ? Number(proposal.security_deposit_amount || 0) - Number(proposal.deposit_credit_amount || 0) + Number(proposal.deposit_exception_amount || 0)
            : null
        }
        onReported={fetchProposal}
      />
      {/* Record the monthly / pro-rata first invoice payment (bank transfer) */}
      <ReportPaymentDialog
        open={reportPiOpen}
        onOpenChange={setReportPiOpen}
        entityType="billing_statement"
        entityId={proposal?.pi_statement_id ?? null}
        partyLabel={`${proposal?.lead?.company || [proposal?.lead?.first_name, proposal?.lead?.last_name].filter(Boolean).join(" ")} · ${proposal?.proposal_number} · first-month proforma`}
        suggestedAmount={proposal?.pi_statement_total ?? null}
        onReported={fetchProposal}
      />
      <Dialog open={monthlyPayDialogOpen} onOpenChange={setMonthlyPayDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Banknote className="h-5 w-5 text-blue-600" />
              Record Payment Received
            </DialogTitle>
            <p className="text-sm text-muted-foreground">
              {proposal.proposal_number} — Monthly / Pro-rata Charge
            </p>
          </DialogHeader>
          <ActionFactsStrip action={PROPOSAL_ACTIONS.recordPaymentReceived} />

          <div className="space-y-4">
            {(() => {
              const expectedAmt = proposal.first_payment?.expected ?? Number(proposal.total_amount || 0);
              const dueAmt = proposal.first_payment?.balance ?? expectedAmt;
              const enteredAmt = parseFloat(monthlyPayAmount) || 0;
              return (
                <div className="space-y-1.5">
                  <Label htmlFor="mrp-amount">
                    Amount Received (₹) <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    id="mrp-amount"
                    type="number"
                    min={0}
                    step={0.01}
                    value={monthlyPayAmount}
                    onChange={(e) => setMonthlyPayAmount(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    Expected: ₹{expectedAmt.toLocaleString("en-IN")}
                    {dueAmt < expectedAmt ? ` · still due ₹${dueAmt.toLocaleString("en-IN")}` : ""}
                  </p>
                  {enteredAmt > 0 && enteredAmt < dueAmt && (
                    <p className="text-xs text-amber-800">
                      Part receipt: ₹{(dueAmt - enteredAmt).toLocaleString("en-IN")} will stay due.
                    </p>
                  )}
                </div>
              );
            })()}

              <div className="space-y-1.5">
                <Label htmlFor="mrp-date">Date received in bank</Label>
                <Input id="mrp-date" type="date" max={todayIst()} value={monthlyPayDate} onChange={(e) => setMonthlyPayDate(e.target.value)} />
              </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="mrp-medium">Payment Mode</Label>
                <select
                  id="mrp-medium"
                  value={monthlyPayMedium}
                  onChange={(e) => setMonthlyPayMedium(e.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm"
                >
                  <option value="">Select mode</option>
                  <option value="neft">NEFT</option>
                  <option value="rtgs">RTGS</option>
                  <option value="upi">UPI</option>
                  <option value="cheque">Cheque</option>
                  <option value="cash">Cash</option>
                  <option value="razorpay">Razorpay</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mrp-ref">Reference / UTR</Label>
                <Input
                  id="mrp-ref"
                  value={monthlyPayRef}
                  onChange={(e) => setMonthlyPayRef(e.target.value)}
                  placeholder="UTR or transaction ID"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="mrp-notes">
                Internal Note (for Accounts) <span className="text-destructive">*</span>
              </Label>
              <Textarea
                id="mrp-notes"
                value={monthlyPayNotes}
                onChange={(e) => setMonthlyPayNotes(e.target.value)}
                placeholder="Where this money came from and how it was already invoiced — never shown to the customer"
                rows={2}
              />
              <CheckAccountingNoteButton
                note={monthlyPayNotes}
                accountingHead="Membership Fee"
                context={`${proposal.proposal_number} — monthly / pro-rata charge`}
              />
            </div>

            <div className="space-y-1.5">
              <Label>Payment Proof (screenshot / PDF)</Label>
              <input
                ref={monthlyPayFileInputRef}
                type="file"
                accept="image/*,application/pdf"
                className="hidden"
                onChange={(e) => setMonthlyPayFile(e.target.files?.[0] || null)}
              />
              {monthlyPayFile ? (
                <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                  <span className="truncate text-muted-foreground">{monthlyPayFile.name}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setMonthlyPayFile(null);
                      if (monthlyPayFileInputRef.current) monthlyPayFileInputRef.current.value = "";
                    }}
                    className="ml-2 text-muted-foreground hover:text-destructive"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => monthlyPayFileInputRef.current?.click()}
                >
                  <Upload className="mr-2 h-4 w-4" />
                  Upload proof of payment
                </Button>
              )}
              <p className="text-xs text-muted-foreground">Optional — JPEG, PNG or PDF, max 10 MB</p>
            </div>

            {/* Out-of-order money is normal, so this warns rather than blocks. */}
            {proposal.deposit_payment_status !== "paid" &&
              Number(proposal.security_deposit_months || 0) > 0 && (
                <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  The security deposit is still outstanding. You can record this payment, but the
                  linked contract stays blocked from activation until the deposit is settled too.
                </div>
              )}

            <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
              No email is sent to the customer — this is an internal record.
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <Button
                variant="outline"
                onClick={() => setMonthlyPayDialogOpen(false)}
                disabled={monthlyPaySubmitting}
              >
                Cancel
              </Button>
              <Button
                onClick={handleMonthlyPaySubmit}
                disabled={monthlyPaySubmitting || monthlyPayNotes.trim().length < 10}
              >
                {monthlyPaySubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {monthlyPaySubmitting ? "Saving…" : "Record Receipt"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Apply Deposit Credit Dialog (admin/manager) */}
      <Dialog open={depositCreditOpen} onOpenChange={setDepositCreditOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Banknote className="h-5 w-5 text-amber-600" />
              Apply Deposit Credit
            </DialogTitle>
            <p className="text-sm text-muted-foreground">
              {proposal.proposal_number} — Required deposit ₹{Number(proposal.security_deposit_amount || 0).toLocaleString("en-IN")}
            </p>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="dc-amount">Credit Amount (₹) <span className="text-destructive">*</span></Label>
              <Input
                id="dc-amount"
                type="number"
                min={0}
                step={0.01}
                value={depositCreditAmount}
                onChange={(e) => setDepositCreditAmount(e.target.value)}
                placeholder="e.g. 23000"
              />
              <p className="text-xs text-muted-foreground">
                Deposit already held from a prior contract, to be netted off. The required deposit stays unchanged — only the balance below is collected.
              </p>
              {(() => {
                const required = Number(proposal.security_deposit_amount || 0);
                const credit = parseFloat(depositCreditAmount) || 0;
                const balance = Math.max(0, required - credit);
                return (
                  <p className="text-xs font-medium text-amber-800">
                    Balance to collect: ₹{balance.toLocaleString("en-IN")}
                  </p>
                );
              })()}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="dc-reason">Reason <span className="text-destructive">*</span></Label>
              <Textarea
                id="dc-reason"
                value={depositCreditReason}
                onChange={(e) => setDepositCreditReason(e.target.value)}
                placeholder="e.g. Refundable deposit held from terminated contract TWV-C-00xx, confirmed by accounts"
                rows={2}
              />
              <p className="text-xs text-muted-foreground">Kept on record for audit — explains why less deposit was collected.</p>
            </div>

            <div className="space-y-1.5">
              <Label>Proof (accounts confirmation) <span className="text-destructive">*</span></Label>
              <input
                ref={creditFileInputRef}
                type="file"
                accept="image/*,application/pdf"
                className="hidden"
                onChange={(e) => setDepositCreditProofFile(e.target.files?.[0] || null)}
              />
              {depositCreditProofFile ? (
                <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                  <span className="truncate text-muted-foreground">{depositCreditProofFile.name}</span>
                  <button
                    type="button"
                    onClick={() => { setDepositCreditProofFile(null); if (creditFileInputRef.current) creditFileInputRef.current.value = ""; }}
                    className="ml-2 text-muted-foreground hover:text-destructive"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => creditFileInputRef.current?.click()}
                >
                  <Upload className="mr-2 h-4 w-4" />
                  Upload proof
                </Button>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <Button
                variant="outline"
                onClick={() => setDepositCreditOpen(false)}
                disabled={depositCreditSubmitting}
              >
                Cancel
              </Button>
              <Button
                onClick={submitDepositCredit}
                disabled={depositCreditSubmitting}
                className="bg-amber-600 hover:bg-amber-700 text-white"
              >
                {depositCreditSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {depositCreditSubmitting ? "Saving…" : "Apply Credit"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Remove Deposit Exception Dialog */}
      <Dialog open={removeExceptionOpen} onOpenChange={(o) => { if (!removeExceptionSubmitting) setRemoveExceptionOpen(o); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Remove the deposit exception?</DialogTitle>
            <DialogDescription>
              The required deposit goes back to ₹{Number(proposal?.security_deposit_amount || 0).toLocaleString("en-IN")}
              {Number(proposal?.deposit_credit_amount || 0) > 0 ? " less the held credit" : ""}. Any deposit link or email already sent for the adjusted amount must be cancelled first.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="rde-reason">Reason <span className="text-destructive">*</span> <span className="text-muted-foreground font-normal">(min 10 characters)</span></Label>
            <Textarea id="rde-reason" rows={2} value={removeExceptionReason} onChange={(e) => setRemoveExceptionReason(e.target.value)} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoveExceptionOpen(false)} disabled={removeExceptionSubmitting}>Keep it</Button>
            <Button variant="destructive" onClick={submitRemoveException} disabled={removeExceptionSubmitting || removeExceptionReason.trim().length < 10}>
              {removeExceptionSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Remove exception
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Deposit Exception Dialog */}
      <Dialog open={depositExceptionOpen} onOpenChange={setDepositExceptionOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Banknote className="h-5 w-5 text-amber-600" />
              Deposit Exception
            </DialogTitle>
            <p className="text-sm text-muted-foreground">
              {proposal.proposal_number} — required deposit ₹{Number(proposal.security_deposit_amount || 0).toLocaleString("en-IN")}
            </p>
          </DialogHeader>

          <div className="space-y-4">
            <div className="flex rounded-md border overflow-hidden">
              <button
                type="button"
                disabled={!canReduceDeposit}
                title={!canReduceDeposit ? "Reducing the deposit needs an admin or manager" : undefined}
                onClick={() => setDepositExceptionDirection("decrease")}
                className={`flex-1 py-2 text-sm flex items-center justify-center gap-1.5 ${
                  !canReduceDeposit
                    ? "bg-muted text-muted-foreground cursor-not-allowed"
                    : depositExceptionDirection === "decrease"
                      ? "bg-amber-600 text-white font-medium"
                      : "hover:bg-muted"
                }`}
              >
                {!canReduceDeposit && <Lock className="h-3.5 w-3.5" />}
                Reduce
              </button>
              <button
                type="button"
                onClick={() => setDepositExceptionDirection("increase")}
                className={`flex-1 py-2 text-sm border-l ${
                  depositExceptionDirection === "increase" ? "bg-amber-600 text-white font-medium" : "hover:bg-muted"
                }`}
              >
                Increase
              </button>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="de-amount">Amount (₹) <span className="text-destructive">*</span></Label>
              <Input
                id="de-amount"
                type="number"
                min={0}
                step={0.01}
                value={depositExceptionAmount}
                onChange={(e) => setDepositExceptionAmount(e.target.value)}
                placeholder="e.g. 5000"
              />
              {(() => {
                const magnitude = parseFloat(depositExceptionAmount) || 0;
                const signed = depositExceptionDirection === "decrease" ? -magnitude : magnitude;
                const newRequired = Math.max(0, Number(proposal.security_deposit_amount || 0) + signed);
                return (
                  <p className="text-xs font-medium text-amber-800">
                    New required deposit: ₹{newRequired.toLocaleString("en-IN")}
                  </p>
                );
              })()}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="de-reason">Reason <span className="text-destructive">*</span></Label>
              <Textarea
                id="de-reason"
                value={depositExceptionReason}
                onChange={(e) => setDepositExceptionReason(e.target.value)}
                placeholder="e.g. Long-standing tenant, one month waived on manager approval"
                rows={2}
              />
              <p className="text-xs text-muted-foreground">Kept on record for audit — explains why the required deposit was overridden.</p>
            </div>

            <div className="space-y-1.5">
              <Label>Proof <span className="text-muted-foreground font-normal">(optional)</span></Label>
              <input
                ref={exceptionFileInputRef}
                type="file"
                accept="image/*,application/pdf"
                className="hidden"
                onChange={(e) => setDepositExceptionProofFile(e.target.files?.[0] || null)}
              />
              {depositExceptionProofFile ? (
                <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                  <span className="truncate text-muted-foreground">{depositExceptionProofFile.name}</span>
                  <button
                    type="button"
                    onClick={() => { setDepositExceptionProofFile(null); if (exceptionFileInputRef.current) exceptionFileInputRef.current.value = ""; }}
                    className="ml-2 text-muted-foreground hover:text-destructive"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => exceptionFileInputRef.current?.click()}
                >
                  <Upload className="mr-2 h-4 w-4" />
                  Upload proof
                </Button>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <Button
                variant="outline"
                onClick={() => setDepositExceptionOpen(false)}
                disabled={depositExceptionSubmitting}
              >
                Cancel
              </Button>
              <Button
                onClick={submitDepositException}
                disabled={depositExceptionSubmitting || (depositExceptionDirection === "decrease" && !canReduceDeposit)}
                className="bg-amber-600 hover:bg-amber-700 text-white"
              >
                {depositExceptionSubmitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {depositExceptionSubmitting ? "Saving…" : "Apply Exception"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
