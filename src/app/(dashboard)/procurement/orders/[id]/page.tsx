"use client";

import { cycleSpan, outsideCycleWarning } from "@/lib/procurement/service-report-period";
import { CYCLE_UNIT_LABEL } from "@/lib/procurement/amc-billing";
import { amcNotReceived, assetsNeedingDetails, linesWithoutAsset, receiptHref, AMC_NOT_RECEIVED_WARNING, type AssetForAmc } from "@/lib/procurement/amc-received";
import { ChainLockBanner, ChainStatusCard, useChainState } from "@/components/procurement/chain-lock";
import { PoCorrectMenu } from "@/components/procurement/po-correct-menu";
import { RollbackDialog } from "@/components/procurement/rollback-dialog";
import { useState, useEffect, useCallback, useRef } from "react";
import { ApprovalVerdict, BillAccountFields, useBillAccount } from "@/components/procurement/bill-account-fields";
import { requestInvoiceExtraction } from "@/lib/procurement/invoice-extract-client";
import { useCurrentUser } from "@/providers/current-user-provider";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  ChevronLeft, Loader2, Truck, MapPin, User, Calendar,
  FileText, PackageOpen, Receipt, Download, CreditCard,
  Clock, Paperclip, X, CheckCircle2, Package, ClipboardList, Info,
  AlertTriangle, Undo2, Mail, Wrench, Phone, CalendarDays,
  XCircle, Edit3, Save, ChevronDown,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
// Type-only import — compiles away, no runtime cost. Keeps Parameters<typeof ...> working.
import type { generatePurchaseOrderPDF, CompanyForPdf } from "@/lib/po-pdf-generator";
import { TWV_LOGO_BASE64, MEDWORKS_LOGO_BASE64 } from "@/lib/logo-data";
import {
  PO_STATUS_LABELS, PO_STATUS_COLORS, BILLING_CYCLE_LABELS,
  PO_ADVANCE_STATUS_LABELS, PO_ADVANCE_STATUS_COLORS, PO_ADVANCE_PAYMENT_MODE_LABELS,
} from "@/lib/constants";
import { formatDate, formatCurrency } from "@/lib/utils";
import { ServiceCyclesCard, type CycleBill } from "@/components/procurement/service-cycles-card";
import { poKind, PO_KIND_STYLES } from "@/lib/procurement/po-type";
import { PoTypeChip } from "@/components/procurement/po-type-chip";
import { poSkipsDelivery } from "@/lib/procurement/recurring-bill-po";
import { ConvertToServiceDialog, type ConvertBill } from "@/components/procurement/convert-to-service-dialog";
import { CONVERTIBLE_STATUSES } from "@/lib/procurement/convert-to-service";
import { createClient as createBrowserClient } from "@/lib/supabase/client";
import type { PurchaseOrder, AuditLog, PoServiceReport, AmcServiceEvent, AmcStatus } from "@/types";
import { AmcEventDialog } from "@/components/procurement/amc-event-dialog";
import { countedVisitsByAsset } from "@/lib/procurement/amc-lines";
import { AmcLifecycleStrip } from "@/components/procurement/amc-lifecycle-strip";
import { computeAmcLifecycle } from "@/lib/amc-lifecycle";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { QueryButton } from "@/components/queries/query-button";
import { isPreApproved, PRE_APPROVED_LABEL } from "@/components/procurement/pre-approved-badge";
import { PreApprovedConfirm } from "@/components/procurement/pre-approved-confirm";

const ACCEPTED_FILE_TYPES = ["application/pdf", "image/jpeg", "image/jpg", "image/png", "image/webp"];
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB

type ActionType =
  | "mark_ordered"
  | "mark_received"
  | "cancel"
  | "partial_cancel"
  | "record_delivery"
  | "record_service_report"
  | "add_invoice"
  | "reject_delivery"
  | "edit_delivery"
  | "edit_invoice"
  | "approve_advance"
  | "reject_advance"
  | "terminate_amc"
  | "email_po";

// ─── Timeline helper ─────────────────────────────────────────────────────────
interface TimelineItem {
  id: string;
  ts: string;
  type: "created" | "ordered" | "delivery" | "service_report" | "invoice" | "status" | "advance";
  title: string;
  subtitle: string;
  fileUrl?: string | null;
  fileLabel?: string;
  deliveryReceiptId?: string;
  billId?: string;
  billApprovalStatus?: string;
}

function buildTimeline(
  po: PurchaseOrder,
  auditEvents: AuditLog[]
): TimelineItem[] {
  const items: TimelineItem[] = [];

  // PO Created
  items.push({
    id: "created",
    ts: po.created_at,
    type: "created",
    title: "PO Created",
    subtitle: po.orderer?.full_name ?? po.orderer?.email ?? "—",
  });

  // Audit-driven events (mark_ordered, cancellations, etc.)
  for (const ev of auditEvents) {
    const changes = ev.changes as Record<string, { old: unknown; new: unknown }> | null;
    const newStatus = changes?.status?.new as string | undefined;
    if (!newStatus) continue;

    if (newStatus === "ordered") {
      const performer = (ev as unknown as { performer?: { full_name?: string } }).performer;
      items.push({
        id: ev.id,
        ts: ev.created_at,
        type: "ordered",
        title: "Marked as Ordered",
        subtitle: performer?.full_name ?? "—",
      });
    } else if (newStatus === "cancelled") {
      const performer = (ev as unknown as { performer?: { full_name?: string } }).performer;
      items.push({
        id: ev.id,
        ts: ev.created_at,
        type: "status",
        title: "Order Cancelled",
        subtitle: performer?.full_name ?? "—",
      });
    } else if (newStatus === "partially_cancelled") {
      const performer = (ev as unknown as { performer?: { full_name?: string } }).performer;
      items.push({
        id: ev.id,
        ts: ev.created_at,
        type: "status",
        title: "Closed Short — undelivered qty released",
        subtitle: performer?.full_name ?? "—",
      });
    }
  }

  // Delivery receipts
  for (const dr of po.po_delivery_receipts ?? []) {
    items.push({
      id: `dr-${dr.id}`,
      ts: dr.received_at,
      type: "delivery",
      title: `${dr.dc_number ? `Delivery Received — ${dr.dc_number}` : "Delivery Received"}${dr.reversed_at ? " (reversed — stock taken back out)" : ""}`,
      subtitle: dr.receiver?.full_name ?? "—",
      fileUrl: dr.file_url,
      fileLabel: "View Challan",
      deliveryReceiptId: dr.id,
    });
  }

  // Service reports
  for (const sr of (po.po_service_reports as PoServiceReport[] | undefined) ?? []) {
    const invoiced = (po.vendor_bills ?? []).some((b) => b.service_report_id === sr.id);
    items.push({
      id: `sr-${sr.id}`,
      ts: sr.created_at,
      type: "service_report",
      title: `Service Report — Cycle ${sr.cycle_number}`,
      subtitle: `${formatDate(sr.period_from)} – ${formatDate(sr.period_to)} · ${sr.recorder?.full_name ?? "—"}${invoiced ? " · Invoiced" : " · Pending invoice"}`,
      fileUrl: sr.report_file_url,
      fileLabel: "View Report",
    });
  }

  // Advance payment processed
  if (po.advance_status === "processed" && po.advance_processed_at) {
    items.push({
      id: "advance-processed",
      ts: po.advance_processed_at,
      type: "advance",
      title: "Advance Payment Processed",
      subtitle: `${formatCurrency(po.advance_amount ?? 0)} · ${po.advance_payment_mode ? PO_ADVANCE_PAYMENT_MODE_LABELS[po.advance_payment_mode] ?? po.advance_payment_mode.toUpperCase() : ""}${po.advance_payment_date ? ` · ${formatDate(po.advance_payment_date)}` : ""}`,
    });
  }

  // Vendor bills / invoices
  for (const bill of po.vendor_bills ?? []) {
    items.push({
      id: `bill-${bill.id}`,
      ts: bill.created_at,
      type: "invoice",
      title: `Invoice — ${bill.bill_number}`,
      subtitle: `${formatCurrency(bill.total_amount)}${isPreApproved(bill) ? ` · ${PRE_APPROVED_LABEL}` : bill.approval_status === "approved" ? " · Approved for Payment" : bill.approval_status === "rejected" ? " · Rejected" : bill.approval_status === "withdrawn" ? " · Withdrawn" : " · Pending Payment Approval"}${bill.creator?.full_name ? ` · by ${bill.creator.full_name}` : ""}`,
      fileUrl: bill.invoice_file_url,
      fileLabel: "View Invoice",
      billId: bill.id,
      billApprovalStatus: bill.approval_status,
    });
  }

  // Sort chronologically
  return items.sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime());
}

const TIMELINE_DOT_COLORS: Record<TimelineItem["type"], string> = {
  created: "bg-blue-500",
  ordered: "bg-blue-600",
  delivery: "bg-green-500",
  service_report: "bg-teal-500",
  invoice: "bg-purple-500",
  status: "bg-gray-400",
  advance: "bg-orange-500",
};

// ─── File validation helper ───────────────────────────────────────────────────
function validateFile(file: File): string | null {
  if (!ACCEPTED_FILE_TYPES.includes(file.type)) {
    return "Only PDF, JPEG, PNG, or WebP files are accepted";
  }
  if (file.size > MAX_FILE_SIZE) {
    return "File size must be under 10 MB";
  }
  return null;
}

// ─── PO PDF company helper ─────────────────────────────────────────────────────
// po.companies is joined server-side by GET /api/procurement/orders/[id] and is NOT NULL
// in the DB, but the type allows null — guard defensively rather than crash on a stale/bad fetch.
function getCompanyForPdf(po: PurchaseOrder): CompanyForPdf | null {
  const company = po.companies;
  if (!company) return null;
  const isWorkvilla = company.brand_name === "Workvilla";
  return {
    name: company.name,
    brand_name: company.brand_name,
    gstin: company.gstin ?? null,
    address: company.address ?? null,
    city: company.city ?? null,
    state: company.state ?? null,
    pincode: company.pincode ?? null,
    phone: company.phone ?? null,
    email: company.email ?? null,
    logoBase64: isWorkvilla ? TWV_LOGO_BASE64 : MEDWORKS_LOGO_BASE64,
    // Workvilla's source is a wide wordmark (52x13 default in the generator);
    // MedWorks Plus's is a square icon lockup — render it as a square so it
    // doesn't stretch.
    ...(isWorkvilla ? {} : { logoWidth: 13, logoHeight: 13 }),
  };
}

// ─── File upload helper ───────────────────────────────────────────────────────
async function uploadFile(file: File, bucket: string): Promise<string> {
  const supabase = createBrowserClient();
  const ext = file.name.split(".").pop() ?? "pdf";
  const filePath = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
  const { error } = await supabase.storage.from(bucket).upload(filePath, file);
  if (error) throw new Error(error.message);
  const { data } = supabase.storage.from(bucket).getPublicUrl(filePath);
  return data.publicUrl;
}

// ─── File attachment display ──────────────────────────────────────────────────
function FileAttachment({
  file,
  onRemove,
}: {
  file: File;
  onRemove: () => void;
}) {
  return (
    <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2.5">
      <FileText className="h-4 w-4 text-primary flex-shrink-0" />
      <span className="text-sm flex-1 truncate">{file.name}</span>
      <span className="text-xs text-muted-foreground">
        {(file.size / 1024).toFixed(0)} KB
      </span>
      <button
        type="button"
        onClick={onRemove}
        className="ml-1 text-muted-foreground hover:text-destructive"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

function FileDropzone({
  fileRef,
  label,
  required,
  onChange,
}: {
  fileRef: React.RefObject<HTMLInputElement | null>;
  label: string;
  required?: boolean;
  onChange: (file: File) => void;
}) {
  return (
    <div
      className="flex items-center justify-center rounded-md border-2 border-dashed border-muted-foreground/25 px-4 py-5 cursor-pointer hover:border-muted-foreground/50 transition-colors"
      onClick={() => fileRef.current?.click()}
    >
      <div className="text-center">
        <Paperclip className="h-5 w-5 text-muted-foreground mx-auto mb-1" />
        <p className="text-sm text-muted-foreground">
          {label}
        </p>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept=".pdf,.jpg,.jpeg,.png,.webp"
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const err = validateFile(f);
          if (err) { toast.error(err); e.target.value = ""; return; }
          onChange(f);
        }}
      />
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────
export default function PurchaseOrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { chain: cycle, locked, reload: reloadChain } = useChainState({ poId: id });
  const router = useRouter();
  const { user, loading: userLoading } = useCurrentUser();
  const currentUserRole = user?.role ?? null;

  const [po, setPo] = useState<PurchaseOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [auditEvents, setAuditEvents] = useState<AuditLog[]>([]);

  const [actionDialog, setActionDialog] = useState<ActionType | null>(null);

  // Mark Ordered
  // (no extra state needed)

  // Cancel (with delivery-aware warnings)
  const [forceCancelStep, setForceCancelStep] = useState<1 | 2>(1);

  // Reject Delivery
  const [rejectDeliveryId, setRejectDeliveryId] = useState<string | null>(null);

  // Email PO
  const [emailTo, setEmailTo] = useState("");
  const [emailSaveToVendor, setEmailSaveToVendor] = useState(false);
  const [emailSending, setEmailSending] = useState(false);

  // Partial Cancel
  const [partialCancelQtys, setPartialCancelQtys] = useState<Record<string, string>>({});
  const [hasBill, setHasBill] = useState(false);
  const [showConvert, setShowConvert] = useState(false);

  // Record Delivery
  const [dcNumber, setDcNumber] = useState("");
  const [dcDate, setDcDate] = useState("");
  const [dcFile, setDcFile] = useState<File | null>(null);
  const [dcNotes, setDcNotes] = useState("");
  const [dcQtys, setDcQtys] = useState<Record<string, string>>({});
  const [dcUploading, setDcUploading] = useState(false);
  const dcFileRef = useRef<HTMLInputElement>(null);

  // Add Invoice
  const [invNumber, setInvNumber] = useState("");
  const [invDate, setInvDate] = useState("");
  const [invDueDate, setInvDueDate] = useState("");
  const [invAmount, setInvAmount] = useState("");
  const [preApprovedOpen, setPreApprovedOpen] = useState(false);
  const [invFile, setInvFile] = useState<File | null>(null);
  // Account numbers read off the chosen invoice; the sequence drops a slow read of a replaced file.
  const [invRead, setInvRead] = useState<{ reading: boolean; numbers: string[] }>({ reading: false, numbers: [] });
  const invReadSeq = useRef(0);
  const [invNotes, setInvNotes] = useState("");
  const [invUploading, setInvUploading] = useState(false);
  const invFileRef = useRef<HTMLInputElement>(null);
  // Service PO invoice: which service report this invoice covers
  const [invServiceReportId, setInvServiceReportId] = useState("");
  // AMC contracts auto-approve every invoice after the first — this opts a
  // specific one back into manual review (e.g. amount or date looks off).
  const [invAmcManualReview, setInvAmcManualReview] = useState(false);

  // Edit Delivery (correct a wrong DC upload — file/number/date/notes only, no qty changes)
  const [editDeliveryId, setEditDeliveryId] = useState<string | null>(null);
  const [editDcNumber, setEditDcNumber] = useState("");
  const [editDcDate, setEditDcDate] = useState("");
  const [editDcFile, setEditDcFile] = useState<File | null>(null);
  const [editDcExistingUrl, setEditDcExistingUrl] = useState("");
  const [editDcNotes, setEditDcNotes] = useState("");
  const [editDcSaving, setEditDcSaving] = useState(false);
  const editDcFileRef = useRef<HTMLInputElement>(null);

  // Edit Invoice (correct a wrong invoice upload — locked once approved for payment)
  const [editBillId, setEditBillId] = useState<string | null>(null);
  const [editInvNumber, setEditInvNumber] = useState("");
  const [editInvDate, setEditInvDate] = useState("");
  const [editInvDueDate, setEditInvDueDate] = useState("");
  const [editInvAmount, setEditInvAmount] = useState("");
  const [editInvFile, setEditInvFile] = useState<File | null>(null);
  const [editInvExistingUrl, setEditInvExistingUrl] = useState("");
  const [editInvNotes, setEditInvNotes] = useState("");
  const [editInvLoading, setEditInvLoading] = useState(false);
  const [editInvSaving, setEditInvSaving] = useState(false);
  const editInvFileRef = useRef<HTMLInputElement>(null);


  // Record Service Report
  const [srCycleNumber, setSrCycleNumber] = useState("");
  const [srServiceDate, setSrServiceDate] = useState("");
  const [srFile, setSrFile] = useState<File | null>(null);
  const [srNotes, setSrNotes] = useState("");
  const [srUploading, setSrUploading] = useState(false);
  const srFileRef = useRef<HTMLInputElement>(null);

  // AMC Events
  const [amcEvents, setAmcEvents] = useState<AmcServiceEvent[]>([]);
  const [amcEventsLoaded, setAmcEventsLoaded] = useState(false);
  const [amcEventsLoading, setAmcEventsLoading] = useState(false);
  const [voidEvent, setVoidEvent] = useState<AmcServiceEvent | null>(null);
  const [showAmcEventDialog, setShowAmcEventDialog] = useState(false);
  // AMC contact edit mode
  const [amcEditMode, setAmcEditMode] = useState(false);
  // Termination reason — captured in the confirm dialog before calling the API
  const [terminationReason, setTerminationReason] = useState("");
  const [amcContactName, setAmcContactName] = useState("");
  const [amcHelpline, setAmcHelpline] = useState("");
  const [amcContactEmail, setAmcContactEmail] = useState("");
  const [amcStartDate, setAmcStartDate] = useState("");
  const [amcEndDate, setAmcEndDate] = useState("");
  const [amcVisitsCovered, setAmcVisitsCovered] = useState("");
  const [amcUnlimited, setAmcUnlimited] = useState(false);
  const [amcSaving, setAmcSaving] = useState(false);

  const today = new Date().toISOString().split("T")[0];

  const fetchPo = useCallback(async () => {
    setLoading(true);
    const res = await fetch(`/api/procurement/orders/${id}`);
    if (res.ok) {
      const json = await res.json();
      setPo(json.data);
      setAuditEvents(json.audit_events ?? []);
    } else {
      toast.error("Failed to load purchase order");
      router.push("/procurement/orders");
    }
    setLoading(false);
  }, [id, router]);

  useEffect(() => { fetchPo(); }, [fetchPo]);

  // Load AMC events (called on demand when AMC section is first rendered)
  const fetchAmcEvents = useCallback(async () => {
    if (amcEventsLoaded) return;
    setAmcEventsLoading(true);
    try {
      const res = await fetch(`/api/procurement/amc/${id}/events`);
      const data = await res.json();
      setAmcEvents(data.data ?? []);
      setAmcEventsLoaded(true);
    } catch {
      toast.error("Failed to load AMC service events");
    } finally {
      setAmcEventsLoading(false);
    }
  }, [id, amcEventsLoaded]);

  const saveAmcDetails = async () => {
    setAmcSaving(true);
    try {
      const res = await fetch(`/api/procurement/orders/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_amc_details",
          amc_start_date: amcStartDate || null,
          amc_end_date: amcEndDate || null,
          amc_visits_covered: amcUnlimited ? null : amcVisitsCovered ? parseInt(amcVisitsCovered) : null,
          amc_contact_name: amcContactName || null,
          amc_helpline_number: amcHelpline || null,
          amc_contact_email: amcContactEmail || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) { toast.error(json.error || "Failed to save AMC details"); return; }
      toast.success("AMC details saved");
      setAmcEditMode(false);
      await fetchPo();
    } finally {
      setAmcSaving(false);
    }
  };

  // Check if a vendor bill exists for this PO when status is invoice_received
  useEffect(() => {
    if (po?.status === "invoice_received" && po?.id) {
      fetch(`/api/procurement/bills?po_id=${po.id}`)
        .then((r) => r.json())
        .then((j) => setHasBill((j.data?.length ?? 0) > 0))
        .catch(() => setHasBill(false));
    }
  }, [po?.id, po?.status]);

  // ── Simple PATCH actions (mark_ordered, cancel, partial_cancel) ────────────
  const performAction = async (
    action: ActionType,
    extra?: Record<string, unknown>
  ) => {
    setActionLoading(true);
    try {
      const res = await fetch(`/api/procurement/orders/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Action failed");
        return;
      }
      const msgs: Partial<Record<ActionType, string>> = {
        mark_ordered: "Order marked as ordered",
        cancel: "Order cancelled",
        partial_cancel: "Order closed short — undelivered qty released back to PR",
        approve_advance: "Advance payment approved — accounts can now process payment",
        reject_advance: "Advance payment rejected",
        terminate_amc: "AMC terminated — events history preserved",
      };
      toast.success(msgs[action] ?? "Done");
      if (action === "terminate_amc") {
        const gone: string[] = json.bills_withdrawn ?? [];
        const left: Array<{ bill_number: string; why: string }> = json.bills_left ?? [];
        if (gone.length) toast.success(`Withdrew ${gone.length} unpaid bill${gone.length > 1 ? "s" : ""}: ${gone.join(", ")}`);
        if (left.length) {
          toast.warning(`Still open on this AMC: ${left.map((l) => `${l.bill_number} ${l.why}`).join("; ")}`, { duration: 15000 });
        }
      }
      setActionDialog(null);
      setPartialCancelQtys({});
      setForceCancelStep(1);
      await fetchPo();
    } finally {
      setActionLoading(false);
    }
  };

  // ── Reject Delivery ──────────────────────────────────────────────────────
  const rejectDelivery = async (deliveryId: string) => {
    setActionLoading(true);
    try {
      const res = await fetch(
        `/api/procurement/orders/${id}/deliveries?delivery_id=${deliveryId}`,
        { method: "DELETE" }
      );
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to reject delivery");
        return;
      }
      toast.success("Delivery rejected — quantities reversed");
      setActionDialog(null);
      setRejectDeliveryId(null);
      await fetchPo();
    } finally {
      setActionLoading(false);
    }
  };

  // ── Record Delivery ────────────────────────────────────────────────────────
  const submitDelivery = async () => {
    if (!dcDate) { toast.error("Delivery date is required"); return; }
    if (dcDate < today) { toast.error("Delivery date cannot be in the past. Please select today or a future date."); return; }
    if (!dcFile) { toast.error("Please upload the delivery challan file"); return; }

    const items = (po?.purchase_order_items ?? []).map((item) => ({
      po_item_id: item.id,
      qty_received: parseFloat(dcQtys[item.id] || "0"),
    }));

    for (const i of items) {
      if (isNaN(i.qty_received) || i.qty_received < 0) {
        toast.error("All quantities must be valid non-negative numbers");
        return;
      }
    }
    if (items.every((i) => i.qty_received === 0)) {
      toast.error("At least one item must have a quantity greater than 0");
      return;
    }

    setDcUploading(true);
    try {
      let fileUrl: string;
      try {
        fileUrl = await uploadFile(dcFile, "delivery-challans");
      } catch (err) {
        toast.error(`File upload failed: ${err instanceof Error ? err.message : "Unknown error"}`);
        return;
      }

      const res = await fetch(`/api/procurement/orders/${id}/deliveries`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dc_number: dcNumber.trim() || null,
          dc_date: dcDate,
          file_url: fileUrl,
          notes: dcNotes.trim() || null,
          items,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to record delivery");
        return;
      }

      toast.success("Delivery recorded successfully");
      setActionDialog(null);
      setDcFile(null);
      setDcQtys({});
      setDcNumber("");
      setDcNotes("");
      setDcDate("");
      if (dcFileRef.current) dcFileRef.current.value = "";
      await fetchPo();
    } finally {
      setDcUploading(false);
    }
  };

  // ── Edit Delivery (correct a wrong DC upload) ──────────────────────────────
  const openEditDelivery = (deliveryId: string) => {
    const receipt = (po?.po_delivery_receipts ?? []).find((dr) => dr.id === deliveryId);
    if (!receipt) return;
    setEditDeliveryId(deliveryId);
    setEditDcNumber(receipt.dc_number ?? "");
    setEditDcDate(receipt.dc_date ?? "");
    setEditDcNotes(receipt.notes ?? "");
    setEditDcExistingUrl(receipt.file_url ?? "");
    setEditDcFile(null);
    setActionDialog("edit_delivery");
  };

  const submitEditDelivery = async () => {
    if (!editDeliveryId) return;
    if (!editDcDate) { toast.error("Delivery date is required"); return; }
    if (!editDcFile && !editDcExistingUrl) { toast.error("Please upload the delivery challan file"); return; }

    setEditDcSaving(true);
    try {
      let fileUrl = editDcExistingUrl;
      if (editDcFile) {
        try {
          fileUrl = await uploadFile(editDcFile, "delivery-challans");
        } catch (err) {
          toast.error(`File upload failed: ${err instanceof Error ? err.message : "Unknown error"}`);
          return;
        }
      }

      const res = await fetch(
        `/api/procurement/orders/${id}/deliveries?delivery_id=${editDeliveryId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dc_number: editDcNumber.trim() || null,
            dc_date: editDcDate,
            file_url: fileUrl,
            notes: editDcNotes.trim() || null,
          }),
        }
      );
      const json = await res.json();
      if (!res.ok) {
        toast.error(typeof json.error === "string" ? json.error : "Failed to update delivery challan");
        return;
      }

      toast.success("Delivery challan corrected");
      setActionDialog(null);
      setEditDeliveryId(null);
      setEditDcFile(null);
      if (editDcFileRef.current) editDcFileRef.current.value = "";
      await fetchPo();
    } finally {
      setEditDcSaving(false);
    }
  };

  // ── Record Service Report ──────────────────────────────────────────────────
  const submitServiceReport = async () => {
    const cycleNum = parseInt(srCycleNumber);
    if (!srCycleNumber || isNaN(cycleNum) || cycleNum < 1) {
      toast.error("Cycle number is required"); return;
    }
    if (!srServiceDate) { toast.error("Enter the date the service visit happened"); return; }
    if (!srFile) { toast.error("Please upload the service report file"); return; }

    setSrUploading(true);
    try {
      let fileUrl: string;
      try {
        fileUrl = await uploadFile(srFile, "service-reports");
      } catch (err) {
        toast.error(`File upload failed: ${err instanceof Error ? err.message : "Unknown error"}`);
        return;
      }

      const res = await fetch("/api/procurement/service-reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          po_id: po?.id,
          cycle_number: cycleNum,
          service_date: srServiceDate,
          report_file_url: fileUrl,
          notes: srNotes.trim() || null,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(typeof json.error === "string" ? json.error : "Failed to record service report");
        return;
      }

      toast.success(`Service report for Cycle ${cycleNum} recorded`);
      setActionDialog(null);
      setSrCycleNumber("");
      setSrServiceDate("");
      setSrFile(null);
      setSrNotes("");
      if (srFileRef.current) srFileRef.current.value = "";
      await fetchPo();
    } finally {
      setSrUploading(false);
    }
  };

  useEffect(() => {
    const seq = ++invReadSeq.current;
    setInvRead({ reading: !!invFile, numbers: [] });
    if (!invFile) return;
    requestInvoiceExtraction(invFile).then((read) => {
      if (seq === invReadSeq.current) setInvRead({ reading: false, numbers: read?.accountNumbers ?? [] });
    });
  }, [invFile]);
  const invAmountNum = parseFloat(invAmount);
  const billAccount = useBillAccount({
    vendorId: po?.vendor_id,
    poId: po?.id,
    enabled: actionDialog === "add_invoice",
    amount: isFinite(invAmountNum) && invAmountNum > 0 ? invAmountNum : null,
    invoiceNumbers: invRead.numbers,
  });

  // ── Add Invoice (inline) ───────────────────────────────────────────────────
  const submitInvoice = async (confirmed = false) => {
    if (invUploading) return;
    if (!invDate) { toast.error("Invoice date is required"); return; }
    const amount = parseFloat(invAmount);
    if (!invAmount || isNaN(amount) || amount <= 0) {
      toast.error("Invoice amount must be greater than 0");
      return;
    }
    if (!invFile) { toast.error("Please upload the vendor invoice file"); return; }
    if (invRead.reading) { toast.info("Still reading the invoice. Save again in a moment."); return; }
    if (billAccount.problem) { toast.error(billAccount.problem); return; }
    if (po?.po_type === "service" && !invServiceReportId) {
      toast.error("Please select the service cycle this invoice covers");
      return;
    }

    // Proportionate value check for goods POs with delivery shortfall
    if (po?.po_type !== "service" && !poSkipsDelivery({ poType: po?.po_type, requestBillingAccountId: po?.purchase_requests?.billing_account_id }) && po?.purchase_order_items && po?.po_delivery_receipts) {
      const priceMap: Record<string, number> = {};
      for (const item of po.purchase_order_items) {
        priceMap[item.id] = Number(item.unit_price ?? 0);
      }
      let receivedValue = 0;
      for (const receipt of po.po_delivery_receipts) {
        for (const ri of receipt.po_delivery_receipt_items ?? []) {
          receivedValue += (priceMap[ri.po_item_id] ?? 0) * Number(ri.qty_received);
        }
      }
      if (receivedValue > 0 && receivedValue < Number(po.total_ordered_amount) && amount > receivedValue) {
        toast.error(
          `Invoice amount (${formatCurrency(amount)}) exceeds the proportionate value of goods received (${formatCurrency(receivedValue)}). Only goods worth ${formatCurrency(receivedValue)} have been received against the PO value of ${formatCurrency(po.total_ordered_amount)}.`,
          { duration: 8000 }
        );
        return;
      }
    }

    const ceiling = po?.po_type === "service" && po?.unit_cost_per_cycle
      ? Number(po.unit_cost_per_cycle)
      : Number(po?.total_ordered_amount ?? 0);
    if (ceiling > 0 && amount > ceiling) {
      toast.error(`Invoice amount cannot exceed ${po?.po_type === "service" ? "cycle cost" : "PO value"} (${formatCurrency(ceiling)})`);
      return;
    }

    if (!confirmed && billAccount.verdict.kind === "auto") { setPreApprovedOpen(true); return; }

    setInvUploading(true);
    try {
      let fileUrl: string;
      try {
        fileUrl = await uploadFile(invFile, "vendor-invoices");
      } catch (err) {
        toast.error(`File upload failed: ${err instanceof Error ? err.message : "Unknown error"}`);
        return;
      }

      const res = await fetch("/api/procurement/bills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          po_id: po?.id,
          vendor_id: po?.vendor_id,
          invoice_number: invNumber.trim() || null,
          invoice_date: invDate,
          due_date: invDueDate || null,
          total_amount: amount,
          notes: invNotes.trim() || null,
          invoice_file_url: fileUrl,
          service_report_id: invServiceReportId || null,
          amc_manual_review_requested: invAmcManualReview,
          ...billAccount.payload,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(typeof json.error === "string" ? json.error : "Failed to create vendor invoice");
        return;
      }

      if (json.data.auto_approved) {
        const payOn = json.data.payment_batch_date ? ` Payment date ${formatDate(json.data.payment_batch_date)}.` : "";
        toast.success(`${json.data.bill_number} auto-approved and sent to Accounts.${payOn}`, { duration: 8000 });
      } else {
        const why = json.data.held_reason ? ` ${json.data.held_reason}` : "";
        toast.success(`${json.data.bill_number} saved and sent for approval.${why}`, { duration: 8000 });
      }
      for (const w of (json.warnings as string[] | undefined) ?? []) toast.warning(w, { duration: 8000 });
      setActionDialog(null);
      setInvFile(null);
      setInvNumber("");
      setInvDate("");
      setInvDueDate("");
      setInvAmount("");
      setInvNotes("");
      setInvServiceReportId("");
      setInvAmcManualReview(false);
      if (invFileRef.current) invFileRef.current.value = "";
      await fetchPo();
    } finally {
      setInvUploading(false);
    }
  };

  // ── Edit Invoice (correct a wrong invoice upload) ──────────────────────────
  const openEditInvoice = async (billId: string) => {
    setEditBillId(billId);
    setActionDialog("edit_invoice");
    setEditInvLoading(true);
    try {
      const res = await fetch(`/api/procurement/bills/${billId}`);
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Failed to load invoice details");
        setActionDialog(null);
        return;
      }
      const bill = json.data;
      setEditInvNumber(bill.invoice_number ?? "");
      setEditInvDate(bill.invoice_date ?? "");
      setEditInvDueDate(bill.due_date ?? "");
      setEditInvAmount(bill.total_amount != null ? String(bill.total_amount) : "");
      setEditInvNotes(bill.notes ?? "");
      setEditInvExistingUrl(bill.invoice_file_url ?? "");
      setEditInvFile(null);
    } finally {
      setEditInvLoading(false);
    }
  };

  const submitEditInvoice = async () => {
    if (!editBillId) return;
    if (!editInvDate) { toast.error("Invoice date is required"); return; }
    const amount = parseFloat(editInvAmount);
    if (!editInvAmount || isNaN(amount) || amount <= 0) {
      toast.error("Invoice amount must be greater than 0");
      return;
    }
    if (!editInvFile && !editInvExistingUrl) { toast.error("Please upload the vendor invoice file"); return; }

    setEditInvSaving(true);
    try {
      let fileUrl = editInvExistingUrl;
      if (editInvFile) {
        try {
          fileUrl = await uploadFile(editInvFile, "vendor-invoices");
        } catch (err) {
          toast.error(`File upload failed: ${err instanceof Error ? err.message : "Unknown error"}`);
          return;
        }
      }

      const res = await fetch(`/api/procurement/bills/${editBillId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "edit_invoice_details",
          invoice_number: editInvNumber.trim() || null,
          invoice_date: editInvDate,
          due_date: editInvDueDate || null,
          total_amount: amount,
          notes: editInvNotes.trim() || null,
          invoice_file_url: fileUrl,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast.error(typeof json.error === "string" ? json.error : "Failed to update invoice");
        return;
      }

      toast.success("Invoice corrected");
      setActionDialog(null);
      setEditBillId(null);
      setEditInvFile(null);
      if (editInvFileRef.current) editInvFileRef.current.value = "";
      await fetchPo();
    } finally {
      setEditInvSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!po) return null;

  const vendor = po.procurement_vendors as {
    id: string; name: string;
    contact_name?: string; contact_phone?: string; contact_email?: string;
  } | null;

  const timelineItems = buildTimeline(po, auditEvents);

  // Determine if this is an AMC PO
  const isAmcPo =
    po.purchase_requests?.expenditure_type === "amc" || !!po.amc_start_date;

  const AMC_STATUS_LABELS: Record<AmcStatus, string> = {
    inactive: "Inactive", active: "Active", expiring: "Expiring Soon",
    exhausted: "Exhausted", expired: "Expired", terminated: "Terminated",
  };
  const AMC_STATUS_BADGE: Record<AmcStatus, string> = {
    inactive: "bg-gray-100 text-gray-600",
    active:   "bg-green-100 text-green-700",
    expiring: "bg-amber-100 text-amber-700",
    exhausted:"bg-red-100 text-red-700",
    expired:  "bg-red-100 text-red-600",
    terminated: "bg-rose-100 text-rose-700",
  };

  // Releasing undelivered quantity is a goods-PO concept: it needs an invoice on
  // file (the API requires invoice_received) and something still undelivered.
  const canReleaseItems =
    po.po_type !== "service" &&
    po.status === "invoice_received" &&
    (po.purchase_order_items ?? []).some((i) => Number(i.quantity_received ?? 0) < Number(i.quantity_ordered));
  // Admin only: an AMC raised as a goods PO can't log reports or bill by cycle until converted.
  const canConvertToService =
    currentUserRole === "admin" &&
    po.po_type === "goods" &&
    isAmcPo &&
    !po.amc_terminated_at &&
    (CONVERTIBLE_STATUSES as readonly string[]).includes(po.status);
  // A recurring-bill PO (phone, internet) has nothing to receive; the invoice follows the order.
  const skipsDelivery = poSkipsDelivery({ poType: po.po_type, requestBillingAccountId: po.purchase_requests?.billing_account_id });
  const canCancelOrder = ["pending", "ordered", "partially_received", "received"].includes(po.status);

  const kind = poKind(po);
  const accent = PO_KIND_STYLES[kind];

  const amcStatus = (po.amc_status ?? "inactive") as AmcStatus;
  const amcVisitsUsed = po.amc_visits_used ?? 0;
  const amcVisitsCoveredNum = po.amc_visits_covered ?? null;
  const amcVisitPct = amcVisitsCoveredNum ? Math.min(100, Math.round((amcVisitsUsed / amcVisitsCoveredNum) * 100)) : 0;
  // Assets this PO covers: one per PO line on a combined PO. POs created before that
  // only have the PO-level asset, so fall back to it.
  const poAssets: Array<{ id: string; name: string; asset_code: string }> = (() => {
    const seen = new Map<string, { id: string; name: string; asset_code: string }>();
    for (const it of (po.purchase_order_items ?? []) as Array<{ linked_asset?: { id: string; name: string; asset_code: string | null } | null }>) {
      if (it.linked_asset) seen.set(it.linked_asset.id, { id: it.linked_asset.id, name: it.linked_asset.name, asset_code: it.linked_asset.asset_code ?? "" });
    }
    return Array.from(seen.values());
  })();
  const perAssetUsed = countedVisitsByAsset(amcEvents, poAssets.map((a) => a.id));

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <PageBreadcrumb
        current={{ label: po.po_number }}
        fallbackParent={{ href: "/procurement/orders", label: "Purchase Orders" }}
      />
      {/* Header */}
      <div className="relative flex items-start justify-between gap-4 pt-4">
        <span aria-hidden className={`absolute inset-x-0 top-0 h-1 rounded-full ${accent.bar}`} />
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={() => router.push("/procurement/orders")}>
            <ChevronLeft className="h-5 w-5" />
          </Button>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-2xl font-bold font-mono">{po.po_number}</h1>
              <PoTypeChip kind={kind} />
              <Badge variant="secondary" className={PO_STATUS_COLORS[po.status]}>
                {PO_STATUS_LABELS[po.status]}
              </Badge>
              {po.po_type !== "service" && (po.tolerance_percent ?? 0) > 0 && (
                <Badge variant="outline" title="Invoice may differ from the PO value by this much without special approval">
                  ± {po.tolerance_percent}% flexible
                </Badge>
              )}
            </div>
            <p className="text-sm text-muted-foreground mt-0.5">
              {vendor?.name ?? "Unknown vendor"}
            </p>
            <div className="mt-2">
              <QueryButton entityType="purchase_order" entityId={po.id} />
            </div>
          </div>
        </div>

        {/* Action buttons */}
        <div className="flex gap-2 flex-wrap justify-end">
          <PoCorrectMenu
            poId={po.id}
            poNumber={po.po_number}
            status={po.status}
            advanceStatus={po.advance_status ?? null}
            advanceApprovalStatus={po.advance_approval_status ?? null}
            amcTerminated={!!po.amc_terminated_at}
            locked={locked}
            isAdmin={currentUserRole === "admin"}
            onDone={() => { fetchPo(); reloadChain(); }}
          />
          {!["cancelled", "partially_cancelled"].includes(po.status) && (
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                const company = getCompanyForPdf(po);
                if (!company) {
                  toast.error("Missing company details for this purchase order");
                  return;
                }
                const { generatePurchaseOrderPDF: gen } = await import("@/lib/po-pdf-generator");
                const pdf = await gen(po as Parameters<typeof generatePurchaseOrderPDF>[0], company);
                pdf.save(`${po.po_number}.pdf`);
              }}
            >
              <Download className="h-4 w-4 mr-1" /> Download PO
            </Button>
          )}
          {!["cancelled", "partially_cancelled"].includes(po.status) && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const vendor = po.procurement_vendors as { contact_email?: string } | null;
                setEmailTo(vendor?.contact_email || "");
                setEmailSaveToVendor(false);
                setActionDialog("email_po");
              }}
            >
              <Mail className="h-4 w-4 mr-1" /> Email PO
            </Button>
          )}
          {po.status === "pending" && (
            <Button
              size="sm"
              className="bg-blue-600 hover:bg-blue-700"
              onClick={() => setActionDialog("mark_ordered")}
              disabled={actionLoading}
            >
              Mark as Ordered
            </Button>
          )}
          {["ordered", "partially_received"].includes(po.status) && po.po_type !== "service" && !skipsDelivery && (
            <Button
              size="sm"
              className="bg-green-600 hover:bg-green-700"
              onClick={() => {
                const initial: Record<string, string> = {};
                for (const item of po.purchase_order_items ?? []) initial[item.id] = "";
                setDcQtys(initial);
                setDcDate(today);
                setActionDialog("record_delivery");
              }}
              disabled={actionLoading}
            >
              <Package className="h-4 w-4 mr-1" /> Record Delivery
            </Button>
          )}
          {isAmcPo && po.status === "ordered" && !po.amc_terminated_at && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setShowAmcEventDialog(true)}
              disabled={actionLoading}
            >
              <Wrench className="h-4 w-4 mr-1" /> Log Breakdown Visit
            </Button>
          )}
          {po.po_type !== "service" && !["cancelled", "partially_cancelled", "invoice_received"].includes(po.status) && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setInvDate(today);
                setInvAmount(String(po.total_ordered_amount || ""));
                setActionDialog("add_invoice");
              }}
              disabled={skipsDelivery ? po.status === "pending" : !(po.po_delivery_receipts ?? []).length}
              title={skipsDelivery ? (po.status === "pending" ? "Mark the order as ordered first" : undefined) : !(po.po_delivery_receipts ?? []).length ? "Record a delivery before uploading a vendor invoice" : undefined}
            >
              <Receipt className="h-4 w-4 mr-1" /> Vendor Invoice
            </Button>
          )}
          {(canReleaseItems || canCancelOrder) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline" disabled={actionLoading}>
                  More <ChevronDown className="h-4 w-4 ml-1" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {canReleaseItems && (
                  <DropdownMenuItem
                    onClick={() => {
                      const initial: Record<string, string> = {};
                      for (const item of po.purchase_order_items ?? []) {
                        initial[item.id] = String(item.quantity_ordered);
                      }
                      setPartialCancelQtys(initial);
                      setActionDialog("partial_cancel");
                    }}
                  >
                    Release unreceived items
                  </DropdownMenuItem>
                )}
                {canCancelOrder && (
                  <DropdownMenuItem
                    className="text-destructive"
                    onClick={() => { setForceCancelStep(1); setActionDialog("cancel"); }}
                  >
                    Cancel order
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      <ChainLockBanner chain={cycle} ref={{ poId: id }} isAdmin={currentUserRole === "admin"} onChanged={() => { fetchPo(); reloadChain(); }} />

      {canConvertToService && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-amber-900">This AMC was raised as a goods PO</p>
            <p className="text-xs text-amber-800 mt-0.5">
              It can&apos;t record service reports or invoice by cycle. Convert it to a service contract to get the cycle billing flow.
            </p>
          </div>
          <Button size="sm" className="bg-amber-600 hover:bg-amber-700" onClick={() => setShowConvert(true)}>
            Convert to service contract
          </Button>
        </div>
      )}

      {/* Asset warnings sit at the top, where the AMC is first read */}
      {po.po_type === "service" && (() => {
        const assetsToFix = assetsNeedingDetails([
          ...(((po.purchase_order_items ?? []) as Array<{ linked_asset?: AssetForAmc | null }>).map((i) => i.linked_asset).filter(Boolean) as AssetForAmc[]),
          ...((po as unknown as { linked_asset?: AssetForAmc | null }).linked_asset ? [(po as unknown as { linked_asset: AssetForAmc }).linked_asset] : []),
        ]);
        const noAssetLink = !!(po as unknown as { linked_asset?: unknown }).linked_asset || !!po.linked_asset_id;
        const notAssets = noAssetLink ? [] : linesWithoutAsset((po.purchase_order_items ?? []) as Array<{ item_name?: string | null; linked_asset_id?: string | null; linked_asset?: unknown }>);
        if (!!po.amc_terminated_at || (assetsToFix.length === 0 && notAssets.length === 0)) return null;
        return (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
            <div className="mb-1 flex items-center gap-1 font-medium"><AlertTriangle className="h-3.5 w-3.5" /> Check the assets on this AMC</div>
            {notAssets.length > 0 && (
              <p className="mb-1">AMC covers assets only. Not linked to an asset: {notAssets.join(", ")}. <Link href="/facility/assets" className="font-medium underline">Add the asset in Facility → Assets</Link>, then use its AMC tab → Set up AMC to cover it.</p>
            )}
            <ul className="space-y-0.5">
              {assetsToFix.map(({ asset, gaps }) => (
                <li key={asset.id ?? asset.asset_code}>
                  <Link href={`/facility/assets/${asset.id}`} className="font-medium underline">{asset.name || asset.asset_code || "Asset"}</Link>: {gaps.join("; ")}
                  {receiptHref(asset) && (
                    <> — <Link href={receiptHref(asset)!} className="font-medium underline">Record the delivery challan</Link></>
                  )}
                </li>
              ))}
            </ul>
          </div>
        );
      })()}

      {/* Details grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium text-muted-foreground">Order Info</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center gap-2.5">
              <Truck className="h-4 w-4 text-muted-foreground flex-shrink-0" />
              <span className="text-sm">
                <span className="text-muted-foreground">Vendor: </span>
                <span className="font-medium">{vendor?.name ?? "—"}</span>
              </span>
            </div>
            {vendor?.contact_name && (
              <div className="flex items-center gap-2.5 pl-[26px]">
                <span className="text-xs text-muted-foreground">
                  {vendor.contact_name}
                  {vendor.contact_phone ? ` · ${vendor.contact_phone}` : ""}
                </span>
              </div>
            )}
            {po.locations && (
              <div className="flex items-center gap-2.5">
                <MapPin className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                <span className="text-sm">
                  <span className="text-muted-foreground">Location: </span>
                  {po.locations.name}
                </span>
              </div>
            )}
            <div className="flex items-center gap-2.5">
              <User className="h-4 w-4 text-muted-foreground flex-shrink-0" />
              <span className="text-sm">
                <span className="text-muted-foreground">Ordered by: </span>
                {po.orderer?.full_name ?? po.orderer?.email ?? "—"}
              </span>
            </div>
            {po.expected_delivery_date && (
              <div className="flex items-center gap-2.5">
                <Calendar className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                <span className="text-sm">
                  <span className="text-muted-foreground">Expected delivery: </span>
                  {formatDate(po.expected_delivery_date)}
                </span>
              </div>
            )}
            {po.actual_delivery_date && (
              <div className="flex items-center gap-2.5">
                <Calendar className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                <span className="text-sm">
                  <span className="text-muted-foreground">Actual delivery: </span>
                  {formatDate(po.actual_delivery_date)}
                </span>
              </div>
            )}
            {po.purchase_requests && (
              <div className="flex items-center gap-2.5">
                <FileText className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                <span className="text-sm">
                  <span className="text-muted-foreground">Source PR: </span>
                  <Link
                    href={`/procurement/requests/${po.purchase_requests.id}`}
                    className="text-primary hover:underline font-mono"
                  >
                    {po.purchase_requests.pr_number}
                  </Link>
                </span>
              </div>
            )}
            {po.notes && (
              <div className="flex items-start gap-2.5">
                <FileText className="h-4 w-4 text-muted-foreground flex-shrink-0 mt-0.5" />
                <span className="text-sm">
                  <span className="text-muted-foreground">Notes: </span>
                  {po.notes}
                </span>
              </div>
            )}
            {po.payment_terms && (
              <div className="flex items-start gap-2.5">
                <CreditCard className="h-4 w-4 text-muted-foreground flex-shrink-0 mt-0.5" />
                <span className="text-sm">
                  <span className="text-muted-foreground">Payment Terms: </span>
                  {po.payment_terms}
                </span>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium text-muted-foreground">Amount Summary</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Subtotal</span>
              <span className="font-medium">
                {po.total_ordered_amount > 0 ? formatCurrency(po.total_ordered_amount) : "—"}
              </span>
            </div>
            {Number(po.total_gst_amount) > 0 && (
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">GST</span>
                <span className="font-medium">{formatCurrency(po.total_gst_amount!)}</span>
              </div>
            )}
            <div className="flex justify-between items-center">
              <span className="text-sm text-muted-foreground">Total</span>
              <span className="text-xl font-bold">
                {formatCurrency(po.total_amount_with_gst ?? po.total_ordered_amount)}
              </span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Line items</span>
              <span>{po.purchase_order_items?.length ?? 0}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Created</span>
              <span>{formatDate(po.created_at)}</span>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Service Contract Info */}
      {po.po_type === "service" && (
        <Card className="relative overflow-hidden">
          <span aria-hidden className={`absolute inset-y-0 left-0 w-1 ${accent.bar}`} />
          <CardHeader className="pb-3">
            <div className="flex items-center gap-2">
              <ClipboardList className="h-4 w-4 text-muted-foreground" />
              <CardTitle className="text-base">Service Contract</CardTitle>
            </div>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
              <div>
                <p className="text-muted-foreground mb-0.5">{poAssets.length > 1 ? "Assets covered" : "Service"}</p>
                <p className="font-medium">
                  {poAssets.length > 1
                    ? poAssets.map((a) => a.asset_code ?? a.name).join(", ")
                    : po.purchase_order_items?.[0]?.item_name ?? "—"}
                </p>
              </div>
              <div>
                <p className="text-muted-foreground mb-0.5">Start Date</p>
                <p className="font-medium">{po.service_start_date ? formatDate(po.service_start_date) : "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground mb-0.5">Billing Cycle</p>
                <p className="font-medium">{po.billing_cycle ? BILLING_CYCLE_LABELS[po.billing_cycle] : "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground mb-0.5">Total Cycles</p>
                <p className="font-medium">{po.cycle_count ?? "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground mb-0.5">Cost per Cycle</p>
                <p className="font-medium">{po.unit_cost_per_cycle ? formatCurrency(po.unit_cost_per_cycle) : "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground mb-0.5">Total Contract Value</p>
                <p className="font-medium">{po.total_ordered_amount > 0 ? formatCurrency(po.total_ordered_amount) : "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground mb-0.5">Reports Filed</p>
                <p className="font-medium">{po.po_service_reports?.length ?? 0} / {po.cycle_count ?? "?"}</p>
              </div>
              <div>
                <p className="text-muted-foreground mb-0.5">Invoices Filed</p>
                <p className="font-medium">{(po.vendor_bills ?? []).filter((b) => b.service_report_id).length} / {po.cycle_count ?? "?"}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── AMC Contract Panel ─────────────────────────────────────────── */}
      {isAmcPo && (() => {
        // Lazy-load events when this section first renders
        if (!amcEventsLoaded && !amcEventsLoading) fetchAmcEvents();

        const missingInfo = !po.amc_start_date || (!po.amc_contact_name && !po.amc_helpline_number);

        // Live status — reflects today, not the day the PO was created
        const liveLc = computeAmcLifecycle({
          amc_start_date: po.amc_start_date,
          amc_end_date: po.amc_end_date,
          amc_visits_covered: po.amc_visits_covered,
          amc_visits_used: po.amc_visits_used,
          amc_terminated_at: po.amc_terminated_at,
        });
        const isTerminated = !!po.amc_terminated_at;
        // Any live AMC can be retired, whatever its date state or how it was raised.
        const canTerminate = !isTerminated
          && po.status !== "cancelled"
          && (currentUserRole === "admin" || currentUserRole === "manager");

        return (
          <Card className="relative overflow-hidden">
            <span aria-hidden className={`absolute inset-y-0 left-0 w-1 ${accent.bar}`} />
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 flex-wrap">
                  <Wrench className="h-4 w-4 text-blue-600" />
                  <CardTitle className="text-base">AMC Contract</CardTitle>
                  <span className={`inline-flex items-center text-xs px-2 py-0.5 rounded-full font-medium border ${liveLc.badgeClass}`}>
                    {liveLc.label}
                  </span>
                  {amcNotReceived(po) && (
                    <span className="inline-flex items-center gap-1 text-xs text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                      <AlertTriangle className="h-3 w-3" /> {AMC_NOT_RECEIVED_WARNING}
                      {po.status === "pending" ? (
                        <span>— mark the PO as ordered (top of the page), then record the delivery.</span>
                      ) : (
                        <button
                          type="button"
                          className="font-medium underline"
                          onClick={() => {
                            const initial: Record<string, string> = {};
                            for (const item of po.purchase_order_items ?? []) initial[item.id] = "";
                            setDcQtys(initial);
                            setDcDate(today);
                            setActionDialog("record_delivery");
                          }}
                        >
                          Record the delivery challan
                        </button>
                      )}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {!amcEditMode && !isTerminated && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setAmcContactName(po.amc_contact_name ?? "");
                        setAmcHelpline(po.amc_helpline_number ?? "");
                        setAmcContactEmail(po.amc_contact_email ?? "");
                        setAmcStartDate(po.amc_start_date ?? "");
                        setAmcEndDate(po.amc_end_date ?? "");
                        setAmcUnlimited(po.amc_visits_covered == null && !!po.amc_start_date);
                        setAmcVisitsCovered(po.amc_visits_covered ? String(po.amc_visits_covered) : "");
                        setAmcEditMode(true);
                      }}
                    >
                      <Edit3 className="h-3.5 w-3.5 mr-1" /> Edit
                    </Button>
                  )}
                  {canTerminate && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-rose-700 border-rose-200 hover:bg-rose-50"
                      onClick={() => { setTerminationReason(""); setActionDialog("terminate_amc"); }}
                    >
                      <XCircle className="h-3.5 w-3.5 mr-1" /> Terminate AMC
                    </Button>
                  )}
                </div>
              </div>
            </CardHeader>

            <CardContent className="space-y-5">
              {/* Termination banner — supersedes everything else when AMC is terminated */}
              {isTerminated && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <XCircle className="h-4 w-4 text-rose-600 shrink-0" />
                    <p className="text-sm font-semibold text-rose-900">
                      AMC Terminated{po.amc_terminated_at ? ` on ${formatDate(po.amc_terminated_at)}` : ""}
                      {po.terminator?.full_name ? ` by ${po.terminator.full_name}` : ""}
                    </p>
                  </div>
                  {po.amc_termination_reason && (
                    <p className="text-sm text-rose-800 ml-6">{po.amc_termination_reason}</p>
                  )}
                  <p className="text-xs text-rose-700 ml-6">
                    Service events logged before termination remain on record. To resume AMC coverage, create a new Material Request.
                  </p>
                </div>
              )}

              {/* Missing info warning */}
              {!isTerminated && missingInfo && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-800">
                  <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5 text-amber-600" />
                  <span>
                    {!po.amc_start_date
                      ? "AMC contract dates are not set. Add start/end dates to activate tracking."
                      : "AMC contact details are missing. Add helpline/contact info before issuing."}
                  </span>
                </div>
              )}

              {/* Lifecycle strip — Created → Activates → Expires, current position highlighted */}
              {!amcEditMode && po.amc_start_date && po.amc_end_date && (
                <div className="rounded-lg border bg-muted/20 px-4 py-3">
                  <AmcLifecycleStrip
                    createdAt={po.created_at}
                    amcStartDate={po.amc_start_date}
                    amcEndDate={po.amc_end_date}
                    amcVisitsCovered={po.amc_visits_covered}
                    amcVisitsUsed={po.amc_visits_used}
                    amcTerminatedAt={po.amc_terminated_at}
                  />
                </div>
              )}

              {/* Edit form */}
              {amcEditMode ? (
                <div className="space-y-4 rounded-lg border bg-muted/30 p-4">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label className="text-xs">Contract Start Date</Label>
                      <Input type="date" value={amcStartDate} onChange={(e) => setAmcStartDate(e.target.value)} />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs">Contract End Date</Label>
                      <Input type="date" value={amcEndDate} onChange={(e) => setAmcEndDate(e.target.value)} />
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label className="text-xs">Visits / Calls Covered</Label>
                    <div className="flex items-center gap-3">
                      <Input
                        type="number"
                        min={1}
                        placeholder="e.g. 12"
                        value={amcUnlimited ? "" : amcVisitsCovered}
                        onChange={(e) => setAmcVisitsCovered(e.target.value)}
                        disabled={amcUnlimited}
                        className="w-28"
                      />
                      <label className="flex items-center gap-1.5 text-sm cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={amcUnlimited}
                          onChange={(e) => {
                            setAmcUnlimited(e.target.checked);
                            if (e.target.checked) setAmcVisitsCovered("");
                          }}
                          className="rounded"
                        />
                        Unlimited
                      </label>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label className="text-xs">AMC Contact Name</Label>
                      <Input placeholder="e.g. Rajesh Kumar" value={amcContactName} onChange={(e) => setAmcContactName(e.target.value)} />
                    </div>
                    <div className="space-y-1.5">
                      <Label className="text-xs">Helpline / Support No.</Label>
                      <Input placeholder="+91 98400 12345" value={amcHelpline} onChange={(e) => setAmcHelpline(e.target.value)} />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">AMC Contact Email</Label>
                    <Input type="email" placeholder="amc@vendor.com" value={amcContactEmail} onChange={(e) => setAmcContactEmail(e.target.value)} />
                  </div>
                  <div className="flex gap-2 pt-1">
                    <Button size="sm" onClick={saveAmcDetails} disabled={amcSaving}>
                      {amcSaving && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
                      <Save className="h-3.5 w-3.5 mr-1" /> Save
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setAmcEditMode(false)} disabled={amcSaving}>
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                  {/* Contract period */}
                  <div className="space-y-3">
                    <div className="flex items-start gap-2.5">
                      <CalendarDays className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
                      <div>
                        <p className="text-xs text-muted-foreground mb-0.5">Contract Period</p>
                        {po.amc_start_date ? (
                          <p className="text-sm font-medium">
                            {formatDate(po.amc_start_date)} – {po.amc_end_date ? formatDate(po.amc_end_date) : "Open-ended"}
                          </p>
                        ) : (
                          <p className="text-sm text-amber-600">Not set</p>
                        )}
                      </div>
                    </div>

                    {/* Visits counter */}
                    <div className="flex items-start gap-2.5">
                      <Wrench className="h-4 w-4 text-muted-foreground mt-0.5 flex-shrink-0" />
                      <div className="flex-1">
                        <p className="text-xs text-muted-foreground mb-1">Preventive visits <span className="font-normal">(breakdowns are unlimited)</span></p>
                        {poAssets.length > 1 && (
                          <div className="mb-2 space-y-0.5">
                            {poAssets.map((a) => (
                              <div key={a.id} className="flex justify-between text-xs">
                                <span>{a.asset_code ?? a.name}</span>
                                <span className="font-medium">
                                  {perAssetUsed[a.id] ?? 0}{amcVisitsCoveredNum !== null ? ` / ${amcVisitsCoveredNum}` : ""} used
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                        {amcVisitsCoveredNum === null ? (
                          <p className="text-sm font-medium">
                            {amcVisitsUsed} used · <span className="text-blue-600">∞ unlimited</span>
                          </p>
                        ) : (
                          <div className="space-y-1">
                            <div className="flex justify-between text-xs">
                              <span className="font-medium">{amcVisitsUsed} / {amcVisitsCoveredNum} used</span>
                              <span className={amcVisitPct >= 100 ? "text-red-600 font-medium" : "text-muted-foreground"}>{amcVisitPct}%</span>
                            </div>
                            <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                              <div
                                className={`h-full rounded-full ${amcVisitPct >= 100 ? "bg-red-500" : amcVisitPct >= 80 ? "bg-amber-500" : "bg-green-500"}`}
                                style={{ width: `${amcVisitPct}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Contact details */}
                  <div className="space-y-3">
                    {po.amc_contact_name && (
                      <div className="flex items-center gap-2.5">
                        <User className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                        <div>
                          <p className="text-xs text-muted-foreground mb-0.5">AMC Contact</p>
                          <p className="text-sm font-medium">{po.amc_contact_name}</p>
                        </div>
                      </div>
                    )}
                    {po.amc_helpline_number && (
                      <div className="flex items-center gap-2.5">
                        <Phone className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                        <div>
                          <p className="text-xs text-muted-foreground mb-0.5">Helpline</p>
                          <a href={`tel:${po.amc_helpline_number}`} className="text-sm font-medium text-primary hover:underline">
                            {po.amc_helpline_number}
                          </a>
                        </div>
                      </div>
                    )}
                    {po.amc_contact_email && (
                      <div className="flex items-center gap-2.5">
                        <Mail className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                        <div>
                          <p className="text-xs text-muted-foreground mb-0.5">AMC Email</p>
                          <a href={`mailto:${po.amc_contact_email}`} className="text-sm font-medium text-primary hover:underline">
                            {po.amc_contact_email}
                          </a>
                        </div>
                      </div>
                    )}
                    {!po.amc_contact_name && !po.amc_helpline_number && !po.amc_contact_email && (
                      <p className="text-sm text-muted-foreground">No contact details — click Edit to add.</p>
                    )}
                  </div>
                </div>
              )}

              {/* Service Events List */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <p className="text-sm font-medium">Service Events</p>
                  {amcEventsLoaded && (
                    <span className="text-xs text-muted-foreground">
                      {amcEvents.filter((e) => !e.voided_at).length} event{amcEvents.filter((e) => !e.voided_at).length !== 1 ? "s" : ""} logged
                    </span>
                  )}
                </div>

                {amcEventsLoading ? (
                  <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" /> Loading events...
                  </div>
                ) : amcEvents.length === 0 ? (
                  <div className="rounded-lg border border-dashed p-4 text-center">
                    <p className="text-sm text-muted-foreground">No service events logged yet.</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      Click &ldquo;Log Breakdown Visit&rdquo; at the top when a service visit happens.
                    </p>
                  </div>
                ) : (
                  <div className="relative pl-5 space-y-4">
                    <div className="absolute left-[7px] top-2 bottom-2 w-px bg-border" />
                    {amcEvents.map((ev) => {
                      const typeColors: Record<string, string> = {
                        breakdown: "bg-red-500",
                        preventive: "bg-green-500",
                        remote_support: "bg-blue-500",
                        annual_service: "bg-purple-500",
                      };
                      const typeLabels: Record<string, string> = {
                        breakdown: "Breakdown",
                        preventive: "Preventive Visit",
                        remote_support: "Remote Support",
                        annual_service: "Annual Service",
                      };
                      return (
                        <div key={ev.id} className={`relative flex gap-3 ${ev.voided_at ? "opacity-60" : ""}`}>
                          <div className={`absolute -left-5 mt-1 h-3.5 w-3.5 rounded-full border-2 border-background ${typeColors[ev.event_type] ?? "bg-gray-400"}`} />
                          <div className="ml-1 min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <p className={`text-sm font-medium leading-snug ${ev.voided_at ? "line-through" : ""}`}>
                                  #{ev.event_number} · {typeLabels[ev.event_type] ?? ev.event_type}
                                  {ev.voided_at && (
                                    <span className="ml-2 inline-block px-1.5 py-0.5 rounded bg-red-100 text-red-800 text-[10px] font-medium no-underline">
                                      Voided
                                    </span>
                                  )}
                                </p>
                                <p className="text-xs text-muted-foreground mt-0.5">
                                  {formatDate(ev.event_date)}
                                  {ev.technician_name ? ` · ${ev.technician_name}` : ""}
                                  {ev.logger?.full_name ? ` · Logged by ${ev.logger.full_name}` : ""}
                                </p>
                              </div>
                              {ev.report_file_url && (
                                <a
                                  href={ev.report_file_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-xs text-primary hover:underline flex items-center gap-1 flex-shrink-0"
                                >
                                  <Paperclip className="h-3 w-3" /> Job Card
                                </a>
                              )}
                            </div>
                            <p className="text-sm text-muted-foreground mt-1">{ev.issue_description}</p>
                            {ev.voided_at ? (
                              <p className="text-xs text-red-700 mt-0.5">Voided: {ev.void_reason ?? "—"}</p>
                            ) : (
                              currentUserRole === "admin" && !locked && (
                                <button
                                  type="button"
                                  className="text-xs text-red-700 underline underline-offset-2 mt-0.5 hover:text-red-800"
                                  onClick={() => setVoidEvent(ev)}
                                >
                                  Void visit
                                </button>
                              )
                            )}
                            {ev.resolution_notes && (
                              <p className="text-xs text-muted-foreground mt-0.5 italic">{ev.resolution_notes}</p>
                            )}
                            {ev.next_scheduled_date && (
                              <p className="text-xs text-blue-600 mt-0.5">
                                Next visit: {formatDate(ev.next_scheduled_date)}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        );
      })()}

      {voidEvent && (
        <RollbackDialog
          open
          onOpenChange={(o) => { if (!o) setVoidEvent(null); }}
          title={`Void visit #${voidEvent.event_number} — ${po.po_number}`}
          description="Use this for a visit logged in error. It stays on the timeline, marked voided."
          impact={[
            "A preventive or annual visit gives its covered visit back to the contract",
            "An Exhausted contract that is back under its limit returns to Active",
            "Breakdown and remote-support calls don't use a covered visit, so the count stays",
          ]}
          confirmLabel="Void visit"
          successMessage="Visit voided"
          url={`/api/procurement/amc/${id}/events/${voidEvent.id}/void`}
          onDone={async () => {
            const res = await fetch(`/api/procurement/amc/${id}/events`);
            const json = await res.json().catch(() => ({}));
            setAmcEvents(json.data ?? []);
            fetchPo();
          }}
        />
      )}

      {/* Advance Payment */}
      {(po.advance_amount ?? 0) > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CreditCard className="h-4 w-4 text-muted-foreground" />
                <CardTitle className="text-base">Advance Payment</CardTitle>
              </div>
              <Badge
                variant="secondary"
                className={PO_ADVANCE_STATUS_COLORS[po.advance_status ?? "not_required"]}
              >
                {PO_ADVANCE_STATUS_LABELS[po.advance_status ?? "not_required"]}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm">
              <div>
                <p className="text-muted-foreground mb-0.5">Amount</p>
                <p className="font-bold text-base">{formatCurrency(po.advance_amount ?? 0)}</p>
              </div>
              <div>
                <p className="text-muted-foreground mb-0.5">Mode</p>
                <p className="font-medium">
                  {po.advance_payment_mode
                    ? PO_ADVANCE_PAYMENT_MODE_LABELS[po.advance_payment_mode] ?? po.advance_payment_mode.toUpperCase()
                    : "—"}
                </p>
              </div>
              {(po.advance_payment_reference || po.advance_status === "processed") && (
                <div>
                  <p className="text-muted-foreground mb-0.5">Reference (UTR / cheque no.)</p>
                  <p className="font-medium font-mono text-xs">{po.advance_payment_reference || "—"}</p>
                </div>
              )}
              {(po.advance_payment_date || po.advance_status === "processed") && (
                <div>
                  <p className="text-muted-foreground mb-0.5">Paid On</p>
                  <p className="font-medium">{po.advance_payment_date ? formatDate(po.advance_payment_date) : "—"}</p>
                </div>
              )}
              {po.advance_status === "processed" && (
                <div>
                  <p className="text-muted-foreground mb-0.5">Recorded On</p>
                  <p className="font-medium">{po.advance_processed_at ? formatDate(po.advance_processed_at) : "—"}</p>
                </div>
              )}
            </div>
            {po.advance_notes && (
              <p className="text-sm text-muted-foreground">{po.advance_notes}</p>
            )}
            {(() => {
              const u = (po as unknown as { advance_usage?: { advance: number; applied: number; legacyCredit: number; unused: number } | null }).advance_usage;
              if (!u || po.advance_status !== "processed") return null;
              return (
                <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm space-y-1">
                  <div className="flex justify-between"><span className="text-muted-foreground">Applied to bills</span><span className="font-medium">{formatCurrency(u.applied + u.legacyCredit)}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">Still unused</span><span className="font-semibold">{formatCurrency(u.unused)}</span></div>
                  {u.legacyCredit > 0.005 && (
                    <p className="text-xs text-amber-800">
                      {formatCurrency(u.legacyCredit)} of this was credited to bills before advances were tracked, with no payment record. Open each bill to see it and ask Accounts to check it against the bank statement.
                    </p>
                  )}
                  {u.unused > 0.01 && (
                    <p className="text-xs text-muted-foreground">Accounts apply the unused part from an approved bill on this PO, using Apply advance.</p>
                  )}
                </div>
              );
            })()}
            {po.advance_status === "pending" && (() => {
              // Treat null/undefined as pending_review (schema cache lag or pre-migration rows)
              const approvalStatus = po.advance_approval_status ?? "pending_review";
              const needsApproval = approvalStatus === "pending_review";
              const isApproved = approvalStatus === "approved";
              const isAdmin = !userLoading && currentUserRole === "admin";
              return (
                <div className="pt-1 flex flex-wrap items-center gap-2">
                  {needsApproval && isAdmin && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-red-600 border-red-200 hover:bg-red-50"
                        onClick={() => setActionDialog("reject_advance")}
                        disabled={actionLoading}
                      >
                        <XCircle className="h-4 w-4 mr-1" /> Reject Advance
                      </Button>
                      <Button
                        size="sm"
                        className="bg-green-600 hover:bg-green-700"
                        onClick={() => setActionDialog("approve_advance")}
                        disabled={actionLoading}
                      >
                        <CheckCircle2 className="h-4 w-4 mr-1" /> Approve Advance
                      </Button>
                    </>
                  )}
                  {needsApproval && !isAdmin && !userLoading && (
                    <p className="text-xs text-amber-600 font-medium">Awaiting admin approval before payment can be processed</p>
                  )}
                  {isApproved && !po.amc_terminated_at && (
                    <>
                      <p className="text-xs text-muted-foreground">
                        Approved. Finance releases this advance, with the payment mode and reference, from Acc Payables.
                      </p>
                      {["admin", "accounts", "office_admin"].includes(currentUserRole ?? "") && (
                        <Button asChild size="sm" className="bg-orange-600 hover:bg-orange-700">
                          <Link href="/accounting?tab=vendor-payments">Release in Finance</Link>
                        </Button>
                      )}
                    </>
                  )}
                </div>
              );
            })()}
          </CardContent>
        </Card>
      )}

      {/* Terms & Conditions */}
      {po.terms_and_conditions && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-medium text-muted-foreground">Terms &amp; Conditions</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground whitespace-pre-wrap">{po.terms_and_conditions}</p>
          </CardContent>
        </Card>
      )}

      {/* Service billing: next step + one row per cycle */}
      {po.po_type === "service" && (
        <ServiceCyclesCard
          accentBar={accent.bar}
          status={po.status}
          terminated={!!po.amc_terminated_at}
          billingCycle={po.billing_cycle ?? null}
          cycleCount={po.cycle_count ?? null}
          openingCycles={po.opening_cycles ?? 0}
          unitCostPerCycle={po.unit_cost_per_cycle ?? null}
          reports={(po.po_service_reports as PoServiceReport[] | undefined) ?? []}
          bills={(po.vendor_bills ?? []) as CycleBill[]}
          onRecordReport={() => {
            setSrCycleNumber(String((po.opening_cycles ?? 0) + (po.po_service_reports?.length ?? 0) + 1));
            setSrServiceDate("");
            setActionDialog("record_service_report");
          }}
          onUploadInvoice={() => {
            // The banner only offers this when a report is waiting for its invoice,
            // so preselect the oldest one instead of making the user pick it.
            const invoiced = new Set((po.vendor_bills ?? []).map((bl) => bl.service_report_id).filter(Boolean));
            const open = [...((po.po_service_reports as PoServiceReport[] | undefined) ?? [])]
              .sort((x, y) => x.cycle_number - y.cycle_number)
              .find((sr) => !invoiced.has(sr.id));
            setInvServiceReportId(open?.id ?? "");
            setInvDate(today);
            setInvAmount(String(po.unit_cost_per_cycle || ""));
            setActionDialog("add_invoice");
          }}
          onEditInvoice={openEditInvoice}
          canTie={user?.role === "admin"}
          onChanged={fetchPo}
        />
      )}

      {/* Line Items */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center gap-2">
            <PackageOpen className="h-4 w-4 text-muted-foreground" />
            <CardTitle className="text-base">Order Items</CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          {!po.purchase_order_items?.length ? (
            <p className="text-sm text-muted-foreground">No items</p>
          ) : (
            <div className="rounded-md border overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th className="px-3 py-2.5 text-left font-medium">#</th>
                    <th className="px-3 py-2.5 text-left font-medium">Item</th>
                    <th className="px-3 py-2.5 text-right font-medium">Qty Ordered</th>
                    <th className="px-3 py-2.5 text-right font-medium hidden sm:table-cell">Qty Received</th>
                    <th className="px-3 py-2.5 text-left font-medium">Unit</th>
                    <th className="px-3 py-2.5 text-right font-medium hidden sm:table-cell">Unit Price</th>
                    <th className="px-3 py-2.5 text-right font-medium hidden sm:table-cell">GST%</th>
                    <th className="px-3 py-2.5 text-right font-medium hidden sm:table-cell">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {po.purchase_order_items.map((item, idx) => (
                    <tr key={item.id} className="border-b last:border-0">
                      <td className="px-3 py-2.5 text-muted-foreground">{idx + 1}</td>
                      <td className="px-3 py-2.5">
                        <p className="font-medium">{item.item_name}</p>
                        {item.procurement_items?.description && (
                          <p className="text-xs text-blue-600 mt-0.5 italic">
                            {item.procurement_items.description}
                          </p>
                        )}
                        {item.notes && (
                          <p className="text-xs text-muted-foreground mt-0.5">{item.notes}</p>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right">{item.quantity_ordered}</td>
                      <td className="px-3 py-2.5 text-right hidden sm:table-cell">
                        {Number(item.quantity_received) > 0 ? (
                          <span className={
                            Number(item.quantity_received) >= Number(item.quantity_ordered)
                              ? "text-green-700 font-medium"
                              : "text-amber-700 font-medium"
                          }>
                            {item.quantity_received}
                            {Number(item.quantity_received) >= Number(item.quantity_ordered) && (
                              <CheckCircle2 className="inline h-3.5 w-3.5 ml-1 text-green-600" />
                            )}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">0</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-muted-foreground">{item.unit}</td>
                      <td className="px-3 py-2.5 text-right hidden sm:table-cell">
                        {item.unit_price ? formatCurrency(item.unit_price) : "—"}
                      </td>
                      <td className="px-3 py-2.5 text-right hidden sm:table-cell text-muted-foreground">
                        {Number(item.gst_rate) > 0 ? `${item.gst_rate}%` : "—"}
                      </td>
                      <td className="px-3 py-2.5 text-right font-medium hidden sm:table-cell">
                        {item.total_amount
                          ? formatCurrency(Number(item.total_amount) + Number(item.gst_amount ?? 0))
                          : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Activity Timeline */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-muted-foreground" />
            <CardTitle className="text-base">Activity</CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          {timelineItems.length === 0 ? (
            <p className="text-sm text-muted-foreground">No activity recorded yet.</p>
          ) : (
            <div className="relative pl-5">
              {/* Vertical line */}
              <div className="absolute left-[7px] top-2 bottom-2 w-px bg-border" />
              <div className="space-y-5">
                {timelineItems.map((item) => (
                  <div key={item.id} className="relative flex gap-3">
                    {/* Dot */}
                    <div
                      className={`absolute -left-5 mt-1 h-3.5 w-3.5 rounded-full border-2 border-background flex-shrink-0 ${TIMELINE_DOT_COLORS[item.type]}`}
                    />
                    <div className="ml-1 min-w-0">
                      <p className="text-sm font-medium leading-snug">{item.title}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {formatDate(item.ts)} · {item.subtitle}
                      </p>
                      <div className="flex items-center gap-3 mt-1">
                        {item.fileUrl && (
                          <a
                            href={item.fileUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                          >
                            <Paperclip className="h-3 w-3" />
                            {item.fileLabel ?? "View Document"}
                          </a>
                        )}
                        {item.deliveryReceiptId && !["invoice_approved", "cancelled", "partially_cancelled"].includes(po.status) && (
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                            onClick={() => openEditDelivery(item.deliveryReceiptId!)}
                          >
                            <Edit3 className="h-3 w-3" />
                            Edit
                          </button>
                        )}
                        {item.deliveryReceiptId && ["partially_received", "received"].includes(po.status) && (
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 text-xs text-red-600 hover:text-red-700 hover:underline"
                            onClick={() => { setRejectDeliveryId(item.deliveryReceiptId!); setActionDialog("reject_delivery"); }}
                          >
                            <Undo2 className="h-3 w-3" />
                            Reject
                          </button>
                        )}
                        {item.billId && item.billApprovalStatus !== "approved" && (
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                            onClick={() => openEditInvoice(item.billId!)}
                          >
                            <Edit3 className="h-3 w-3" />
                            Edit
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ── Record Service Report dialog ─────────────────────────────────── */}
      <Dialog
        open={actionDialog === "record_service_report"}
        onOpenChange={() => {
          setActionDialog(null);
          setSrFile(null);
          setSrCycleNumber("");
          setSrServiceDate("");
          setSrNotes("");
          if (srFileRef.current) srFileRef.current.value = "";
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Record Service Report — {po?.po_number}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label>Cycle # <span className="text-red-500">*</span></Label>
                <Input
                  type="number"
                  min="1"
                  placeholder="e.g. 1"
                  value={srCycleNumber}
                  onChange={(e) => setSrCycleNumber(e.target.value)}
                />
              </div>
              <div className="space-y-1.5 col-span-2">
                <Label>Service date <span className="text-red-500">*</span></Label>
                <Input
                  type="date"
                  max={new Date().toISOString().slice(0, 10)}
                  value={srServiceDate}
                  onChange={(e) => setSrServiceDate(e.target.value)}
                />
              </div>
            </div>
            {po && (() => {
              const opening = po.opening_cycles ?? 0;
              const reports = [...((po.po_service_reports as PoServiceReport[] | undefined) ?? [])].sort((x, y) => x.cycle_number - y.cycle_number);
              const total = (po.cycle_count ?? 0) + opening;
              const done = opening + reports.length;
              const unit = po.billing_cycle ? CYCLE_UNIT_LABEL[po.billing_cycle] : "cycle";
              const billFor = (id: string) => (po.vendor_bills ?? []).find((b) => b.service_report_id === id);
              return (
                <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm space-y-2">
                  <p>
                    <span className="font-medium">{done} of {total} {unit}s serviced</span>
                    <span className="text-muted-foreground"> · {Math.max(0, total - done)} to go</span>
                  </p>
                  <details>
                    <summary className="cursor-pointer text-xs text-muted-foreground">Previous {unit}s ({done})</summary>
                    <ul className="mt-2 space-y-1.5 text-xs">
                      {done === 0 && <li className="text-muted-foreground">None yet. This is the first.</li>}
                      {opening > 0 && (
                        <li className="text-muted-foreground">
                          {opening === 1 ? `${unit} 1` : `${unit}s 1 to ${opening}`}: serviced, invoiced and paid before this contract was entered here.
                        </li>
                      )}
                      {reports.map((r) => {
                        const bill = billFor(r.id);
                        return (
                          <li key={r.id} className="flex flex-wrap justify-between gap-x-3">
                            <span>
                              <span className="font-medium">{unit} {r.cycle_number}</span>: serviced {formatDate(r.service_date ?? r.period_to)}
                            </span>
                            <span className="text-muted-foreground">
                              {bill ? `Invoiced ${bill.bill_number} · ${bill.payment_status === "paid" ? "paid" : "not paid yet"}` : "Not invoiced yet"}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                </div>
              );
            })()}
            {(() => {
              const span = po ? cycleSpan(po, parseInt(srCycleNumber) || 0) : null;
              const warn = srServiceDate ? outsideCycleWarning(srServiceDate, span) : null;
              return (
                <div className="space-y-1 -mt-2 text-xs">
                  {span && <p className="text-muted-foreground">Cycle {srCycleNumber} runs {formatDate(span.from)} – {formatDate(span.to)}. The visit date is the day the technician came.</p>}
                  {warn && <p className="text-amber-800">{warn}</p>}
                </div>
              );
            })()}
            <div className="space-y-1.5">
              <Label>Service Report File <span className="text-red-500">*</span></Label>
              {srFile ? (
                <FileAttachment file={srFile} onRemove={() => { setSrFile(null); if (srFileRef.current) srFileRef.current.value = ""; }} />
              ) : (
                <FileDropzone
                  fileRef={srFileRef}
                  label="Click to upload service report (PDF, JPG, PNG — max 10 MB)"
                  required
                  onChange={setSrFile}
                />
              )}
            </div>
            <div className="space-y-1.5">
              <Label>Notes</Label>
              <Textarea
                placeholder="Optional notes about this service cycle..."
                value={srNotes}
                onChange={(e) => setSrNotes(e.target.value)}
                rows={2}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setActionDialog(null);
                setSrFile(null);
                setSrCycleNumber("");
                setSrServiceDate("");
                setSrNotes("");
              }}
            >
              Cancel
            </Button>
            <Button
              className="bg-teal-600 hover:bg-teal-700"
              disabled={srUploading}
              onClick={submitServiceReport}
            >
              {srUploading && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Record Report
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Mark as Ordered dialog ───────────────────────────────────────── */}
      <Dialog open={actionDialog === "mark_ordered"} onOpenChange={() => setActionDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Mark as Ordered</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground py-2">
            Confirm that <strong>{po.po_number}</strong> has been sent to the vendor and is now in progress.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setActionDialog(null)}>Cancel</Button>
            <Button
              className="bg-blue-600 hover:bg-blue-700"
              onClick={() => performAction("mark_ordered")}
              disabled={actionLoading}
            >
              {actionLoading && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Mark as Ordered
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Approve Advance dialog ───────────────────────────────────────── */}
      <Dialog open={actionDialog === "approve_advance"} onOpenChange={() => setActionDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Approve Advance Payment</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground py-2">
            Approve the advance of <strong>{formatCurrency(po.advance_amount ?? 0)}</strong> for <strong>{po.po_number}</strong>?
            Accounts will be able to process this payment once approved.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setActionDialog(null)}>Cancel</Button>
            <Button
              className="bg-green-600 hover:bg-green-700"
              onClick={() => performAction("approve_advance")}
              disabled={actionLoading}
            >
              {actionLoading && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              <CheckCircle2 className="h-4 w-4 mr-1" /> Approve
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Reject Advance dialog ────────────────────────────────────────── */}
      <Dialog open={actionDialog === "reject_advance"} onOpenChange={() => setActionDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject Advance Payment</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground py-2">
            Reject the advance of <strong>{formatCurrency(po.advance_amount ?? 0)}</strong> for <strong>{po.po_number}</strong>?
            This advance will not appear in Acc Payables.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setActionDialog(null)}>Cancel</Button>
            <Button
              variant="destructive"
              onClick={() => performAction("reject_advance")}
              disabled={actionLoading}
            >
              {actionLoading && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              <XCircle className="h-4 w-4 mr-1" /> Reject Advance
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Terminate AMC dialog ─────────────────────────────────────────── */}
      <Dialog
        open={actionDialog === "terminate_amc"}
        onOpenChange={() => { setActionDialog(null); setTerminationReason(""); }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Terminate AMC — {po.po_number}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
              <p className="font-medium">This action cannot be undone.</p>
              <ul className="list-disc list-inside text-xs mt-1.5 space-y-0.5 text-rose-800">
                <li>No new breakdowns or service reports can be logged on this AMC</li>
                <li>Existing event history stays visible as institutional memory</li>
                <li>Pending advances will not be processed</li>
                <li>Bills still waiting for approval are withdrawn, so their invoice numbers can be uploaded again on the new AMC. Approved or paid bills stay, and are listed for you to correct</li>
                <li>To resume AMC, create a new Material Request</li>
              </ul>
            </div>
            <div className="space-y-1.5">
              <Label className="text-sm">
                Reason for termination <span className="text-rose-600">*</span>
              </Label>
              <Textarea
                rows={3}
                placeholder="e.g. Vendor failed to respond to 2 consecutive breakdown calls. Switching to a different vendor."
                value={terminationReason}
                onChange={(e) => setTerminationReason(e.target.value)}
              />
              <p className="text-[11px] text-muted-foreground">
                Minimum 10 characters. This reason will be visible on the asset page as part of its history.
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setActionDialog(null); setTerminationReason(""); }}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => performAction("terminate_amc", { termination_reason: terminationReason.trim() })}
              disabled={actionLoading || terminationReason.trim().length < 10}
            >
              {actionLoading && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              <XCircle className="h-4 w-4 mr-1" /> Terminate AMC
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Record Delivery dialog ───────────────────────────────────────── */}
      <Dialog
        open={actionDialog === "record_delivery"}
        onOpenChange={() => {
          setActionDialog(null);
          setDcFile(null);
          setDcQtys({});
          setDcNumber("");
          setDcNotes("");
          setDcDate("");
          if (dcFileRef.current) dcFileRef.current.value = "";
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>Record Delivery — {po?.po_number}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2 overflow-y-auto flex-1 min-h-0">
            {/* DC Number + Date */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>DC Number</Label>
                <Input
                  placeholder="Challan no. (optional)"
                  value={dcNumber}
                  onChange={(e) => setDcNumber(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>DC Date <span className="text-red-500">*</span></Label>
                <Input
                  type="date"
                  min={today}
                  value={dcDate}
                  onChange={(e) => setDcDate(e.target.value)}
                />
                {dcDate && dcDate < today && (
                  <p className="text-xs text-red-600">Date cannot be in the past.</p>
                )}
              </div>
            </div>

            {/* DC File */}
            <div className="space-y-1.5">
              <Label>Delivery Challan File <span className="text-red-500">*</span></Label>
              {dcFile ? (
                <FileAttachment file={dcFile} onRemove={() => { setDcFile(null); if (dcFileRef.current) dcFileRef.current.value = ""; }} />
              ) : (
                <FileDropzone
                  fileRef={dcFileRef}
                  label="Click to upload challan (PDF, JPG, PNG — max 10 MB)"
                  required
                  onChange={setDcFile}
                />
              )}
            </div>

            {/* Per-item qty table */}
            <div>
              <Label className="mb-2 block">Quantities Received <span className="text-red-500">*</span></Label>
              <div className="rounded-md border overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-muted/50">
                      <th className="px-3 py-2 text-left font-medium">Item</th>
                      <th className="px-3 py-2 text-right font-medium">Ordered</th>
                      <th className="px-3 py-2 text-right font-medium">Received</th>
                      <th className="px-3 py-2 text-right font-medium w-28">Receiving Now</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(po?.purchase_order_items ?? []).map((item) => {
                      const alreadyReceived = Number(item.quantity_received ?? 0);
                      const remaining = Number(item.quantity_ordered) - alreadyReceived;
                      return (
                        <tr key={item.id} className="border-b last:border-0">
                          <td className="px-3 py-2">
                            <p className="font-medium leading-snug">{item.item_name}</p>
                            <p className="text-xs text-muted-foreground">{item.unit}</p>
                          </td>
                          <td className="px-3 py-2 text-right text-muted-foreground">
                            {item.quantity_ordered}
                          </td>
                          <td className="px-3 py-2 text-right text-muted-foreground">
                            {alreadyReceived}
                          </td>
                          <td className="px-3 py-2">
                            <Input
                              type="number"
                              min="0"
                              max={remaining}
                              step="0.01"
                              className="h-8 text-right"
                              placeholder="0"
                              value={dcQtys[item.id] ?? ""}
                              onChange={(e) =>
                                setDcQtys((prev) => ({ ...prev, [item.id]: e.target.value }))
                              }
                              disabled={remaining <= 0}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Notes */}
            <div className="space-y-1.5">
              <Label>Notes</Label>
              <Input
                placeholder="Optional notes..."
                value={dcNotes}
                onChange={(e) => setDcNotes(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setActionDialog(null);
                setDcFile(null);
                setDcQtys({});
                setDcNumber("");
                setDcNotes("");
                setDcDate("");
              }}
            >
              Cancel
            </Button>
            <Button
              className="bg-green-600 hover:bg-green-700"
              disabled={dcUploading || actionLoading}
              onClick={submitDelivery}
            >
              {(dcUploading || actionLoading) && (
                <Loader2 className="h-4 w-4 animate-spin mr-1" />
              )}
              Record Delivery
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Add Invoice dialog (inline) ──────────────────────────────────── */}
      <Dialog
        open={actionDialog === "add_invoice"}
        onOpenChange={() => {
          setActionDialog(null);
          setInvFile(null);
          setInvNumber("");
          setInvDate("");
          setInvDueDate("");
          setInvAmount("");
          setInvNotes("");
          setInvServiceReportId("");
          setInvAmcManualReview(false);
          if (invFileRef.current) invFileRef.current.value = "";
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Vendor Invoice — {po?.po_number}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {po && (po.po_type === "service" ? Number(po.unit_cost_per_cycle) > 0 : Number(po.total_ordered_amount) > 0) && (
              <div className="rounded-lg border border-blue-200 bg-blue-50/50 px-3 py-2.5 text-sm text-blue-800">
                {po.po_type === "service"
                  ? <>Cycle cost: <strong>{formatCurrency(po.unit_cost_per_cycle ?? 0)}</strong> — invoice must not exceed this amount.</>
                  : <>PO value: <strong>{formatCurrency(po.total_ordered_amount)}</strong> — invoice must not exceed this amount.</>}
              </div>
            )}

            {isAmcPo && (po?.vendor_bills ?? []).some((b) => b.approval_status === "approved") && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2.5 space-y-2">
                <p className="text-sm text-emerald-800">
                  This AMC contract already has an approved invoice — this one will
                  auto-approve on save and go straight to Acc Payables, no separate
                  sign-off needed.
                </p>
                <label className="flex items-start gap-2 text-xs text-emerald-900 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={invAmcManualReview}
                    onChange={(e) => setInvAmcManualReview(e.target.checked)}
                  />
                  <span>Something&apos;s off this cycle (amount, date, etc.) — send for manual review instead</span>
                </label>
              </div>
            )}

            {po?.po_type === "service" && (() => {
              const invoicedIds = new Set((po.vendor_bills ?? []).map((b) => b.service_report_id).filter(Boolean));
              const uninvoiced = (po.po_service_reports as PoServiceReport[] | undefined ?? []).filter((sr) => !invoicedIds.has(sr.id));
              return (
                <div className="space-y-1.5">
                  <Label>Service Cycle <span className="text-red-500">*</span></Label>
                  <Select value={invServiceReportId} onValueChange={(v) => {
                    setInvServiceReportId(v);
                    if (po.unit_cost_per_cycle) setInvAmount(String(po.unit_cost_per_cycle));
                  }}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select the cycle this invoice covers" />
                    </SelectTrigger>
                    <SelectContent>
                      {uninvoiced.map((sr) => (
                        <SelectItem key={sr.id} value={sr.id}>
                          Cycle {sr.cycle_number} ({formatDate(sr.period_from)} – {formatDate(sr.period_to)})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              );
            })()}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Invoice Number</Label>
                <Input
                  placeholder="Vendor's invoice #"
                  value={invNumber}
                  onChange={(e) => setInvNumber(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Invoice Amount (₹) <span className="text-red-500">*</span></Label>
                <Input
                  type="number"
                  min="0.01"
                  max={po?.total_ordered_amount ?? undefined}
                  step="0.01"
                  placeholder="0.00"
                  value={invAmount}
                  onChange={(e) => setInvAmount(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Invoice Date <span className="text-red-500">*</span></Label>
                <Input
                  type="date"
                  value={invDate}
                  onChange={(e) => setInvDate(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Due Date</Label>
                <Input
                  type="date"
                  value={invDueDate}
                  onChange={(e) => setInvDueDate(e.target.value)}
                />
              </div>
            </div>

            {/* Invoice File Upload */}
            <div className="space-y-1.5">
              <Label>Invoice File <span className="text-red-500">*</span></Label>
              {invFile ? (
                <FileAttachment
                  file={invFile}
                  onRemove={() => { setInvFile(null); if (invFileRef.current) invFileRef.current.value = ""; }}
                />
              ) : (
                <FileDropzone
                  fileRef={invFileRef}
                  label="Click to upload invoice (PDF, JPG, PNG — max 10 MB)"
                  required
                  onChange={setInvFile}
                />
              )}
            </div>

            <BillAccountFields accounts={billAccount.accounts} value={billAccount.value} onChange={billAccount.setValue} locked={billAccount.locked} />
            {invRead.reading && <p className="text-xs text-muted-foreground">Reading the invoice…</p>}
            {/* The AMC notice above already says what happens for a trusted contract. */}
            {!invRead.reading && !(isAmcPo && (po?.vendor_bills ?? []).some((b) => b.approval_status === "approved")) && (
              <ApprovalVerdict verdict={billAccount.verdict} />
            )}

            <div className="space-y-1.5">
              <Label>Notes</Label>
              <Textarea
                placeholder="Any additional notes..."
                value={invNotes}
                onChange={(e) => setInvNotes(e.target.value)}
                rows={2}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setActionDialog(null);
                setInvFile(null);
                setInvNumber("");
                setInvDate("");
                setInvDueDate("");
                setInvAmount("");
                setInvNotes("");
                setInvServiceReportId("");
              }}
            >
              Cancel
            </Button>
            <PreApprovedConfirm
              open={preApprovedOpen}
              onOpenChange={setPreApprovedOpen}
              onConfirm={() => { setPreApprovedOpen(false); void submitInvoice(true); }}
              amount={parseFloat(invAmount) || 0}
              gst={0}
              batchType={billAccount.rule?.default_batch_type}
            />
            <Button disabled={invUploading} onClick={() => submitInvoice()}>
              {invUploading && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Save Invoice
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Edit Delivery dialog (correct a wrong DC upload) ───────────────── */}
      <Dialog
        open={actionDialog === "edit_delivery"}
        onOpenChange={() => {
          setActionDialog(null);
          setEditDeliveryId(null);
          setEditDcFile(null);
          if (editDcFileRef.current) editDcFileRef.current.value = "";
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit Delivery Challan — {po?.po_number}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-xs text-muted-foreground">
              Corrects the challan on file — quantities received are unaffected. To fix a wrong
              quantity, reject this delivery and record it again.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>DC Number</Label>
                <Input
                  placeholder="Challan no. (optional)"
                  value={editDcNumber}
                  onChange={(e) => setEditDcNumber(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>DC Date <span className="text-red-500">*</span></Label>
                <Input
                  type="date"
                  value={editDcDate}
                  onChange={(e) => setEditDcDate(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Delivery Challan File <span className="text-red-500">*</span></Label>
              {editDcFile ? (
                <FileAttachment
                  file={editDcFile}
                  onRemove={() => { setEditDcFile(null); if (editDcFileRef.current) editDcFileRef.current.value = ""; }}
                />
              ) : (
                <>
                  {editDcExistingUrl && (
                    <a
                      href={editDcExistingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-primary hover:underline mb-1.5"
                    >
                      <Paperclip className="h-3 w-3" />
                      View current file
                    </a>
                  )}
                  <FileDropzone
                    fileRef={editDcFileRef}
                    label="Click to replace with a corrected file (PDF, JPG, PNG — max 10 MB)"
                    onChange={setEditDcFile}
                  />
                </>
              )}
            </div>

            <div className="space-y-1.5">
              <Label>Notes</Label>
              <Input
                placeholder="Optional notes..."
                value={editDcNotes}
                onChange={(e) => setEditDcNotes(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => { setActionDialog(null); setEditDeliveryId(null); setEditDcFile(null); }}
            >
              Cancel
            </Button>
            <Button disabled={editDcSaving} onClick={submitEditDelivery}>
              {editDcSaving && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Save Correction
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Edit Invoice dialog (correct a wrong invoice upload) ───────────── */}
      <Dialog
        open={actionDialog === "edit_invoice"}
        onOpenChange={() => {
          setActionDialog(null);
          setEditBillId(null);
          setEditInvFile(null);
          if (editInvFileRef.current) editInvFileRef.current.value = "";
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Edit Invoice — {po?.po_number}</DialogTitle>
          </DialogHeader>
          {editInvLoading ? (
            <div className="flex items-center justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <div className="space-y-4 py-2">
              <p className="text-xs text-muted-foreground">
                Correcting a pending or rejected invoice. This is locked once the invoice has been
                approved for payment.
              </p>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Invoice Number</Label>
                  <Input
                    placeholder="Vendor's invoice #"
                    value={editInvNumber}
                    onChange={(e) => setEditInvNumber(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Invoice Amount (₹) <span className="text-red-500">*</span></Label>
                  <Input
                    type="number"
                    min="0.01"
                    step="0.01"
                    placeholder="0.00"
                    value={editInvAmount}
                    onChange={(e) => setEditInvAmount(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Invoice Date <span className="text-red-500">*</span></Label>
                  <Input
                    type="date"
                    value={editInvDate}
                    onChange={(e) => setEditInvDate(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Due Date</Label>
                  <Input
                    type="date"
                    value={editInvDueDate}
                    onChange={(e) => setEditInvDueDate(e.target.value)}
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>Invoice File <span className="text-red-500">*</span></Label>
                {editInvFile ? (
                  <FileAttachment
                    file={editInvFile}
                    onRemove={() => { setEditInvFile(null); if (editInvFileRef.current) editInvFileRef.current.value = ""; }}
                  />
                ) : (
                  <>
                    {editInvExistingUrl && (
                      <a
                        href={editInvExistingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs text-primary hover:underline mb-1.5"
                      >
                        <Paperclip className="h-3 w-3" />
                        View current file
                      </a>
                    )}
                    <FileDropzone
                      fileRef={editInvFileRef}
                      label="Click to replace with a corrected file (PDF, JPG, PNG — max 10 MB)"
                      onChange={setEditInvFile}
                    />
                  </>
                )}
              </div>

              <div className="space-y-1.5">
                <Label>Notes</Label>
                <Textarea
                  placeholder="Any additional notes..."
                  value={editInvNotes}
                  onChange={(e) => setEditInvNotes(e.target.value)}
                  rows={2}
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => { setActionDialog(null); setEditBillId(null); setEditInvFile(null); }}
            >
              Cancel
            </Button>
            <Button disabled={editInvSaving || editInvLoading} onClick={submitEditInvoice}>
              {editInvSaving && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Save Correction
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Cancel dialog (delivery-aware) ──────────────────────────────── */}
      <Dialog open={actionDialog === "cancel"} onOpenChange={() => { setActionDialog(null); setForceCancelStep(1); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Cancel Purchase Order</DialogTitle>
          </DialogHeader>

          {(() => {
            const receivedItems = (po.purchase_order_items ?? []).filter(
              (i) => Number(i.quantity_received) > 0
            );
            const hasDeliveries = receivedItems.length > 0;

            // Simple cancel — no deliveries
            if (!hasDeliveries) {
              return (
                <>
                  <p className="text-sm text-muted-foreground py-2">
                    Are you sure you want to cancel <strong>{po.po_number}</strong>? This action cannot be undone.
                  </p>
                  <DialogFooter>
                    <Button variant="outline" onClick={() => setActionDialog(null)}>Keep Order</Button>
                    <Button
                      variant="destructive"
                      onClick={() => performAction("cancel")}
                      disabled={actionLoading}
                    >
                      {actionLoading && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
                      Yes, Cancel
                    </Button>
                  </DialogFooter>
                </>
              );
            }

            // Step 1: Warning about received goods
            if (forceCancelStep === 1) {
              return (
                <div className="space-y-4 py-2">
                  <div className="rounded-md border border-amber-300 bg-amber-50 p-3 space-y-2">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 flex-shrink-0" />
                      <p className="text-sm font-medium text-amber-800">This PO has received goods</p>
                    </div>
                    <div className="rounded border border-amber-200 overflow-hidden">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="bg-amber-100/50 border-b border-amber-200">
                            <th className="px-3 py-1.5 text-left font-medium text-amber-900">Item</th>
                            <th className="px-3 py-1.5 text-right font-medium text-amber-900">Received</th>
                          </tr>
                        </thead>
                        <tbody>
                          {receivedItems.map((item) => (
                            <tr key={item.id} className="border-b border-amber-200 last:border-0">
                              <td className="px-3 py-1.5 text-amber-900">{item.item_name}</td>
                              <td className="px-3 py-1.5 text-right text-amber-900">
                                {item.quantity_received} {item.unit}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="text-xs text-amber-700">
                      Cancelling takes these goods back out of stock (never below zero). The delivery challans stay on
                      record, marked reversed. To remove a single wrong delivery instead, reject that delivery.
                    </p>
                  </div>
                  <DialogFooter>
                    <Button
                      variant="outline"
                      onClick={() => { setActionDialog(null); setForceCancelStep(1); }}
                    >
                      Reject Deliveries First
                    </Button>
                    <Button
                      variant="destructive"
                      onClick={() => setForceCancelStep(2)}
                    >
                      Cancel Anyway
                    </Button>
                  </DialogFooter>
                </div>
              );
            }

            // Step 2: Final force-cancel confirmation
            return (
              <div className="space-y-4 py-2">
                <div className="rounded-md border border-red-300 bg-red-50 p-3">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 text-red-600 mt-0.5 flex-shrink-0" />
                    <div className="space-y-1">
                      <p className="text-sm font-medium text-red-800">Stock will be reversed</p>
                      <p className="text-xs text-red-700">
                        The received quantities are taken back out of inventory. If some of the goods have already
                        been used, only what is still in stock is removed. An admin can restore the PO afterwards
                        (Correct → Restore cancelled PO), which puts the stock back.
                      </p>
                    </div>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setForceCancelStep(1)}>Go Back</Button>
                  <Button
                    variant="destructive"
                    onClick={() => performAction("cancel", { force: true })}
                    disabled={actionLoading}
                  >
                    {actionLoading && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
                    Yes, Force Cancel
                  </Button>
                </DialogFooter>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* ── Email PO dialog ─────────────────────────────────────────────────── */}
      <Dialog
        open={actionDialog === "email_po"}
        onOpenChange={() => { setActionDialog(null); setEmailTo(""); setEmailSaveToVendor(false); }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Email Purchase Order</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {!(po.procurement_vendors as { contact_email?: string } | null)?.contact_email && (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-3">
                <p className="text-sm text-amber-800">
                  No email address on file for this vendor. Enter one below.
                </p>
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="email-to">Recipient Email</Label>
              <Input
                id="email-to"
                type="email"
                placeholder="vendor@example.com"
                value={emailTo}
                onChange={(e) => setEmailTo(e.target.value)}
              />
            </div>
            {!(po.procurement_vendors as { contact_email?: string } | null)?.contact_email && emailTo && (
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={emailSaveToVendor}
                  onChange={(e) => setEmailSaveToVendor(e.target.checked)}
                  className="rounded border-gray-300"
                />
                Save this email to vendor for future use
              </label>
            )}
            <p className="text-xs text-muted-foreground">
              The PO PDF will be generated and sent as an attachment.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setActionDialog(null); setEmailTo(""); }}>Cancel</Button>
            <Button
              disabled={emailSending || !emailTo.trim()}
              onClick={async () => {
                const email = emailTo.trim();
                if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                  toast.error("Please enter a valid email address");
                  return;
                }
                const company = getCompanyForPdf(po);
                if (!company) {
                  toast.error("Missing company details for this purchase order");
                  return;
                }
                setEmailSending(true);
                try {
                  const { generatePurchaseOrderPDF: gen } = await import("@/lib/po-pdf-generator");
                  const pdf = await gen(po as Parameters<typeof generatePurchaseOrderPDF>[0], company);
                  const pdfBlob = pdf.output("blob");
                  const formData = new FormData();
                  formData.append("recipients", JSON.stringify([email]));
                  formData.append("pdf", new File([pdfBlob], `${po.po_number}.pdf`, { type: "application/pdf" }));
                  if (emailSaveToVendor) formData.append("save_email", "true");
                  const res = await fetch(`/api/procurement/orders/${id}/email`, {
                    method: "POST",
                    body: formData,
                  });
                  const json = await res.json();
                  if (!res.ok) {
                    toast.error(json.error || "Failed to send email");
                    return;
                  }
                  toast.success(`PO emailed to ${email}`);
                  setActionDialog(null);
                  setEmailTo("");
                  setEmailSaveToVendor(false);
                  if (emailSaveToVendor) fetchPo(); // Refresh to show updated vendor email
                } catch {
                  toast.error("Failed to send email");
                } finally {
                  setEmailSending(false);
                }
              }}
            >
              {emailSending && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Send Email
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Reject Delivery confirmation dialog ────────────────────────────── */}
      <Dialog
        open={actionDialog === "reject_delivery" && !!rejectDeliveryId}
        onOpenChange={() => { setActionDialog(null); setRejectDeliveryId(null); }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject Delivery</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground py-2">
            This will reverse the received quantities from this delivery and delete the delivery record.
            This action cannot be undone.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setActionDialog(null); setRejectDeliveryId(null); }}>
              Keep Delivery
            </Button>
            <Button
              variant="destructive"
              onClick={() => rejectDeliveryId && rejectDelivery(rejectDeliveryId)}
              disabled={actionLoading}
            >
              {actionLoading && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Yes, Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Partial Cancel dialog ─────────────────────────────────────────── */}
      <Dialog
        open={actionDialog === "partial_cancel"}
        onOpenChange={() => { setActionDialog(null); setPartialCancelQtys({}); }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Release unreceived items — {po?.po_number}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">
              Enter the quantity actually delivered. Undelivered quantities are released back to the PR.
            </p>
            {hasBill && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
                A vendor bill exists for this PO. Releasing items does not modify the bill — adjust it separately.
              </p>
            )}
            <div className="rounded-md border overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th className="px-3 py-2 text-left font-medium">Item</th>
                    <th className="px-3 py-2 text-right font-medium">Ordered</th>
                    <th className="px-3 py-2 text-right font-medium w-32">Delivered</th>
                  </tr>
                </thead>
                <tbody>
                  {(po?.purchase_order_items ?? []).map((item) => (
                    <tr key={item.id} className="border-b last:border-0">
                      <td className="px-3 py-2">
                        <p className="font-medium">{item.item_name}</p>
                        <p className="text-xs text-muted-foreground">{item.unit}</p>
                      </td>
                      <td className="px-3 py-2 text-right text-muted-foreground">{item.quantity_ordered}</td>
                      <td className="px-3 py-2">
                        <Input
                          type="number"
                          min="0"
                          max={item.quantity_ordered}
                          step="0.01"
                          className="h-8 text-right"
                          value={partialCancelQtys[item.id] ?? String(item.quantity_ordered)}
                          onChange={(e) => setPartialCancelQtys((prev) => ({ ...prev, [item.id]: e.target.value }))}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1.5">
              Only an admin can reverse this afterwards (Correct → Restore partial cancellation).
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setActionDialog(null); setPartialCancelQtys({}); }}>Keep Order</Button>
            <Button
              variant="destructive"
              disabled={actionLoading}
              onClick={() => {
                const confirmed_items = (po?.purchase_order_items ?? []).map((item) => ({
                  po_item_id: item.id,
                  confirmed_qty: parseFloat(partialCancelQtys[item.id] ?? String(item.quantity_ordered)),
                }));
                for (const ci of confirmed_items) {
                  if (isNaN(ci.confirmed_qty) || ci.confirmed_qty < 0) {
                    toast.error("All quantities must be valid non-negative numbers");
                    return;
                  }
                  const orig = po?.purchase_order_items?.find((i) => i.id === ci.po_item_id);
                  if (orig && ci.confirmed_qty > Number(orig.quantity_ordered)) {
                    toast.error(`Confirmed qty for "${orig.item_name}" exceeds ordered qty`);
                    return;
                  }
                }
                performAction("partial_cancel", { confirmed_items });
              }}
            >
              {actionLoading && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
              Release items
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {canConvertToService && (
        <ConvertToServiceDialog
          open={showConvert}
          onOpenChange={setShowConvert}
          po={{
            id: po.id,
            po_number: po.po_number,
            po_type: po.po_type,
            status: po.status,
            total_ordered_amount: Number(po.total_ordered_amount),
            amc_start_date: po.amc_start_date,
            amc_end_date: po.amc_end_date,
            amc_terminated_at: po.amc_terminated_at,
          }}
          bills={((po.vendor_bills ?? []) as unknown as ConvertBill[])}
          onDone={fetchPo}
        />
      )}

      {/* AMC Service Event Dialog */}
      {isAmcPo && (
        <AmcEventDialog
          open={showAmcEventDialog}
          onOpenChange={setShowAmcEventDialog}
          poId={po.id}
          eventNumber={(amcEvents.length) + 1}
          visitsCovered={amcVisitsCoveredNum}
          visitsUsed={amcVisitsUsed}
          defaultAssetId={poAssets.length > 1 ? null : po.linked_asset_id ?? null}
          poAssets={poAssets}
          perAssetUsed={perAssetUsed}
          onSuccess={() => {
            setAmcEventsLoaded(false);
            fetchAmcEvents();
            fetchPo();
          }}
        />
      )}
    </div>
  );
}
