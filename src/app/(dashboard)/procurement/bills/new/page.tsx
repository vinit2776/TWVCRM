"use client";

import { useState, useEffect, useRef, useCallback, useMemo, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronLeft, Loader2, Paperclip, X, FileText, AlertCircle, Lightbulb, TrendingUp, CalendarClock, PackageSearch } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { createClient as createBrowserClient } from "@/lib/supabase/client";
import { formatCurrency, formatDate } from "@/lib/utils";
import { AlertTriangle } from "lucide-react";
import type { ProcurementVendor, PurchaseOrder, Company } from "@/types";
import { clampTolerancePercent, evaluateInvoiceTolerance } from "@/lib/procurement/price-tolerance";
import type { BillHintsResponse } from "@/app/api/finance-intelligence/bill-hints/route";
import { InvoiceCheckCard, type InvoiceCheckState } from "@/components/procurement/invoice-check-card";
import type { Verdict } from "@/lib/procurement/billing-accounts";
import { RecurringBillCard } from "@/components/procurement/recurring-bill-shortcuts";
import { ApprovalVerdict, BillAccountFields, useBillAccount } from "@/components/procurement/bill-account-fields";
import { buildInvoiceCheckRecord, checkInvoice, type SuggestionField } from "@/lib/procurement/invoice-check";
import { requestInvoiceExtraction } from "@/lib/procurement/invoice-extract-client";
import { BillDeductionsEditor, draftProblem, draftsToPayload, type DeductionDraft } from "@/components/procurement/bill-deductions-editor";
import { ElectricityBillFields, EMPTY_ELECTRICITY_FIELDS, type ElectricityBillFieldsValue } from "@/components/procurement/electricity-bill-fields";
import { PreApprovedConfirm } from "@/components/procurement/pre-approved-confirm";
import { WhatHappens } from "@/components/procurement/what-happens";

function computeReceivedValue(po: PurchaseOrder): number | null {
  if (!po.purchase_order_items || !po.po_delivery_receipts) return null;
  const priceMap: Record<string, number> = {};
  for (const item of po.purchase_order_items) {
    priceMap[item.id] = Number(item.unit_price ?? 0);
  }
  let total = 0;
  for (const receipt of po.po_delivery_receipts) {
    for (const ri of receipt.po_delivery_receipt_items ?? []) {
      total += (priceMap[ri.po_item_id] ?? 0) * Number(ri.qty_received);
    }
  }
  return total;
}

const ACCEPTED_TYPES = ["application/pdf", "image/jpeg", "image/jpg", "image/png", "image/webp"];
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB

function NewVendorBillForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const poId = searchParams.get("po_id");
  const replacesId = searchParams.get("replaces");
  // An approved task spend with no PO that this bill pays.
  const spendId = searchParams.get("spend");
  // A breakdown the AMC does not cover: this bill is the vendor's separate repair bill for it.
  const repairId = searchParams.get("repair");
  const repairPoId = searchParams.get("amc_po");
  const [repairInfo, setRepairInfo] = useState<{ po_number: string; issue_description: string } | null>(null);
  const [spendInfo, setSpendInfo] = useState<{ pr_number: string; issue_number: string | null } | null>(null);

  const today = new Date().toISOString().split("T")[0];

  const presetAccountId = searchParams.get("account_id");
  const [vendorId, setVendorId] = useState(searchParams.get("vendor_id") ?? "");
  // Arriving from a recurring-bill shortcut changes only the query, so the page is not remounted.
  const presetVendorId = searchParams.get("vendor_id");
  useEffect(() => {
    if (presetVendorId) setVendorId(presetVendorId);
  }, [presetVendorId]);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(today);
  const [dueDate, setDueDate] = useState("");
  const [totalAmount, setTotalAmount] = useState("");
  const [toleranceReason, setToleranceReason] = useState("");
  const [gstAmount, setGstAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Duplicate-invoice detector (Finance Intelligence — Day 2)
  type DupCandidate = {
    bill_id: string; bill_number: string;
    invoice_number: string | null; invoice_date: string;
    total_amount: number; similarity_score: number; match_reason: string;
    approval_status: string;
  };
  const [duplicates, setDuplicates] = useState<DupCandidate[]>([]);
  const [checkingDuplicates, setCheckingDuplicates] = useState(false);
  const [duplicateDismissed, setDuplicateDismissed] = useState(false);

  // Exact match = same invoice number for the same vendor (not just fuzzy similarity).
  // Cannot be dismissed — submission is blocked until the user navigates away or changes the invoice number.
  const hasExactDuplicate = duplicates.some((d) => d.match_reason.includes("Same invoice #"));

  // Bill hints (Finance Intelligence — Day 3-5)
  const [hints, setHints] = useState<BillHintsResponse | null>(null);
  const [dueDateHintDismissed, setDueDateHintDismissed] = useState(false);
  const [anomalyDismissed, setAnomalyDismissed] = useState(false);

  // Note suggestions (Finance Intelligence — Day 7)
  const [noteSuggestions, setNoteSuggestions] = useState<string[]>([]);
  const [notesFocused, setNotesFocused] = useState(false);

  // File upload state
  const [invoiceFile, setInvoiceFile] = useState<File | null>(null);
  // Discounts / credit notes claimed with this bill (optional)
  const [deductionDrafts, setDeductionDrafts] = useState<DeductionDraft[]>([]);
  // Advisory read of the uploaded invoice (never blocks, never overwrites typed values)
  const [invoiceCheck, setInvoiceCheck] = useState<InvoiceCheckState>({ status: "idle" });
  const extractSeq = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [vendors, setVendors] = useState<ProcurementVendor[]>([]);
  const [poData, setPoData] = useState<PurchaseOrder | null>(null);
  const [loadingPo, setLoadingPo] = useState(false);
  const [vendorLocked, setVendorLocked] = useState(false);


  // Company selector — required for standalone bills (no PO); inherited read-only when a PO is linked
  const [companyId, setCompanyId] = useState<string>("");
  const [companies, setCompanies] = useState<Company[]>([]);

  // Electricity-provider vendors: a standalone bill must say which location it is for.
  const [elec, setElec] = useState<ElectricityBillFieldsValue>(EMPTY_ELECTRICITY_FIELDS);
  const [elecStatus, setElecStatus] = useState<{ ok: boolean; reason: string | null }>({ ok: true, reason: null });
  const showElectricity = !poId && !!vendors.find((v) => v.id === vendorId)?.is_electricity_provider;
  // Whatever was entered for one vendor means nothing for another.
  useEffect(() => { setElec(EMPTY_ELECTRICITY_FIELDS); }, [vendorId]);

  // Replacement-bill mode
  const [replacesBill, setReplacesBill] = useState<{
    id: string;
    bill_number: string;
    rejection_reason: string | null;
  } | null>(null);

  useEffect(() => {
    fetch("/api/procurement/vendors").then((r) => r.json()).then((j) => {
      setVendors(j.data || []);
    });
  }, []);

  // Companies — deliberately not preselected for standalone bills (no PO): a default is easy to
  // overlook and books the bill to the wrong company. The user must choose; submit is gated on it.
  useEffect(() => {
    fetch("/api/companies")
      .then((r) => r.json())
      .then((j) => {
        const all: Company[] = j.data || [];
        setCompanies(all);
      })
      .catch(() => setCompanies([]));
  }, []);

  // When ?replaces=<id> is present, fetch the predecessor bill so we can show its
  // number + rejection reason and prefill notes
  useEffect(() => {
    if (!replacesId) return;
    fetch(`/api/procurement/bills/${replacesId}`)
      .then((r) => r.json())
      .then((json) => {
        const b = json.data;
        if (!b) return;
        setReplacesBill({ id: b.id, bill_number: b.bill_number, rejection_reason: b.rejection_reason });
        // Pre-fill notes with reference to the rejected bill so accounts has context
        setNotes((prev) =>
          prev.trim()
            ? prev
            : `Replaces ${b.bill_number}${b.rejection_reason ? ` (rejected: ${b.rejection_reason})` : ""}`
        );
      })
      .catch(() => {});
  }, [replacesId]);

  useEffect(() => {
    if (!poId) return;
    setLoadingPo(true);
    fetch(`/api/procurement/orders/${poId}`)
      .then((r) => r.json())
      .then((json) => {
        const po = json.data;
        if (!po) return;
        setPoData(po);
        setVendorId(po.vendor_id);
        setVendorLocked(true);
        setCompanyId(po.company_id);
        if (po.total_ordered_amount > 0) {
          // Pre-fill with received value if there's a shortfall, otherwise full PO value
          const rv = po.po_type !== "service" ? computeReceivedValue(po) : null;
          const prefill = (rv !== null && rv < Number(po.total_ordered_amount)) ? rv : Number(po.total_ordered_amount);
          setTotalAmount(String(prefill));
        }
      })
      .finally(() => setLoadingPo(false));
  }, [poId]);

  useEffect(() => {
    if (!repairId || !repairPoId || poId) return;
    fetch(`/api/procurement/amc/${repairPoId}/events/${repairId}/repair`)
      .then(async (r) => ({ ok: r.ok, json: await r.json().catch(() => ({})) }))
      .then(({ ok, json }) => {
        if (!ok) { toast.error(typeof json.error === "string" ? json.error : "This breakdown can't take a repair bill"); return; }
        const d = json.data;
        setRepairInfo({ po_number: d.po_number, issue_description: d.issue_description });
        setVendorId(d.vendor_id);
        setCompanyId(d.company_id);
        setNotes((n) => n || `Repair bill for AMC breakdown on ${d.po_number}: ${d.issue_description}`);
      })
      .catch(() => {});
  }, [repairId, repairPoId, poId]);

  useEffect(() => {
    if (!spendId || poId) return;
    fetch(`/api/procurement/requests/${spendId}`)
      .then((r) => r.json())
      .then((json) => {
        const pr = json.data;
        if (!pr || !pr.facility_issue_id) return;
        setSpendInfo({ pr_number: pr.pr_number, issue_number: pr.facility_issue?.issue_number ?? null });
        if (pr.spend_vendor_id) setVendorId(pr.spend_vendor_id);
        if (pr.company_id) setCompanyId(pr.company_id);
        if (Number(pr.total_estimated_amount) > 0) setTotalAmount(String(pr.total_estimated_amount));
        setNotes((n) => n || `Task spend ${pr.pr_number}${pr.facility_issue?.issue_number ? ` (${pr.facility_issue.issue_number})` : ""}`);
      })
      .catch(() => {});
  }, [spendId, poId]);

  // ── Steer AMC service invoices to the guided flow ───────────────────────────
  // A standalone bill here has no service_report_id, isn't capped at the cycle
  // cost, and doesn't count against the contract's cycle limit — the invoice
  // dialog on the PO page is the only place those guardrails apply. If the
  // vendor picked here already has an open AMC contract, point at it instead
  // of letting the user quietly bill outside that flow.
  const [vendorAmcPos, setVendorAmcPos] = useState<
    Array<{ id: string; po_number: string; billing_cycle: string | null }>
  >([]);
  const [amcBannerDismissed, setAmcBannerDismissed] = useState(false);

  useEffect(() => {
    setAmcBannerDismissed(false);
    if (poId || !vendorId || repairId) { setVendorAmcPos([]); return; }
    let cancelled = false;
    fetch(`/api/procurement/orders?vendor_id=${vendorId}&limit=25`)
      .then((r) => r.json())
      .then((json) => {
        if (cancelled) return;
        const pos = (json.data ?? []).filter(
          (po: PurchaseOrder) =>
            po.po_type === "service" && !!po.amc_start_date &&
            !po.amc_terminated_at && po.status !== "cancelled"
        );
        setVendorAmcPos(pos);
      })
      .catch(() => { if (!cancelled) setVendorAmcPos([]); });
    return () => { cancelled = true; };
  }, [vendorId, poId, repairId]);


  // ── Duplicate-invoice detector — debounced check ─────────────────────────
  useEffect(() => {
    // Reset dismissal whenever the inputs change
    setDuplicateDismissed(false);

    const amt = parseFloat(totalAmount);
    if (!vendorId || !invoiceNumber.trim() || !isFinite(amt) || amt <= 0 || !invoiceDate) {
      setDuplicates([]);
      return;
    }

    let cancelled = false;
    setCheckingDuplicates(true);

    const t = setTimeout(async () => {
      try {
        const res = await fetch("/api/procurement/bills/check-duplicate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            vendor_id: vendorId,
            invoice_number: invoiceNumber.trim(),
            total_amount: amt,
            invoice_date: invoiceDate,
          }),
        });
        if (cancelled) return;
        const json = await res.json();
        setDuplicates(json.candidates ?? []);
      } catch {
        if (!cancelled) setDuplicates([]);
      } finally {
        if (!cancelled) setCheckingDuplicates(false);
      }
    }, 500);

    return () => { cancelled = true; clearTimeout(t); };
  }, [vendorId, invoiceNumber, totalAmount, invoiceDate]);

  // ── Bill hints — debounced fetch (Day 3-5) ──────────────────────────────────
  useEffect(() => {
    // Reset dismissals when inputs change
    setDueDateHintDismissed(false);
    setAnomalyDismissed(false);

    const amt = parseFloat(totalAmount);
    if (!vendorId) { setHints(null); return; }

    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const res = await fetch("/api/finance-intelligence/bill-hints", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            vendor_id: vendorId,
            ...(isFinite(amt) && amt > 0 ? { total_amount: amt } : {}),
            ...(invoiceDate ? { invoice_date: invoiceDate } : {}),
            ...(poId ? { po_id: poId } : {}),
          }),
        });
        if (!cancelled && res.ok) {
          setHints(await res.json());
        }
      } catch {
        // non-fatal — hints are cosmetic
      }
    }, 600);

    return () => { cancelled = true; clearTimeout(t); };
  }, [vendorId, totalAmount, invoiceDate, poId]);

  // ── Note suggestions — debounced fetch (Day 7) ──────────────────────────────
  useEffect(() => {
    if (!vendorId || !notesFocused) { setNoteSuggestions([]); return; }
    const q = notes.trim();
    // Only query when ≥3 chars typed, or on first focus (show recent notes)
    if (q.length > 0 && q.length < 3) { setNoteSuggestions([]); return; }

    let cancelled = false;
    const delay = q.length === 0 ? 0 : 300;
    const t = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ vendor_id: vendorId });
        if (q) params.set("q", q);
        const res = await fetch(`/api/finance-intelligence/note-suggestions?${params}`);
        if (!cancelled && res.ok) {
          const json = await res.json();
          // Don't show suggestions that exactly match what's already typed
          const filtered = (json.suggestions as string[]).filter(
            (s) => s.toLowerCase() !== q.toLowerCase(),
          );
          setNoteSuggestions(filtered);
        }
      } catch { /* non-fatal */ }
    }, delay);

    return () => { cancelled = true; clearTimeout(t); };
  }, [vendorId, notes, notesFocused]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!ACCEPTED_TYPES.includes(file.type)) {
      toast.error("Only PDF, JPEG, PNG, or WebP files are accepted");
      e.target.value = "";
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      toast.error("File size must be under 10 MB");
      e.target.value = "";
      return;
    }
    setInvoiceFile(file);
    runInvoiceCheck(file);
  };

  // One read per upload. A failure shows a short reason; manual entry carries on.
  const runInvoiceCheck = (file: File) => {
    const seq = ++extractSeq.current;
    setInvoiceCheck({ status: "loading" });
    requestInvoiceExtraction(file).then((result) => {
      if (seq !== extractSeq.current) return;
      setInvoiceCheck(result.ok ? { status: "ok", extracted: result.extracted } : { status: "unavailable", reason: result.reason });
    });
  };

  // The account number comes from this read; saving before it ends would send the bill for approval.
  const readingInvoice = invoiceCheck.status === "loading";

  const applyInvoiceSuggestion = useCallback((field: SuggestionField, value: string) => {
    if (field === "amount") setTotalAmount(value);
    else if (field === "gstAmount") setGstAmount(value);
    else if (field === "invoiceNumber") setInvoiceNumber(value);
    else setInvoiceDate(value);
  }, []);

  const removeFile = () => {
    extractSeq.current++;
    setInvoiceCheck({ status: "idle" });
    setInvoiceFile(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const receivedValue = poData && poData.po_type !== "service" ? computeReceivedValue(poData) : null;
  const hasShortfall = receivedValue !== null && receivedValue < Number(poData?.total_ordered_amount ?? 0);
  // Effective ceiling: received value if shortfall, otherwise full PO value
  const effectiveCeiling = hasShortfall ? receivedValue! : (poData ? Number(poData.total_ordered_amount) : null);

  // Price tolerance (goods POs): the invoice may drift past the PO value inside the band;
  // outside it the bill is flagged for an admin, with a reason from here.
  const tolerancePercent = poData && poData.po_type !== "service" ? clampTolerancePercent(poData.tolerance_percent) : 0;
  const amountNum = parseFloat(totalAmount);
  const priorInvoiced = ((poData as unknown as { vendor_bills?: { id: string; total_amount: number; approval_status: string }[] } | null)?.vendor_bills ?? [])
    .filter((b) => b.approval_status !== "rejected" && b.id !== replacesBill?.id)
    .reduce((sum, b) => sum + Number(b.total_amount), 0);
  const toleranceOutcome =
    tolerancePercent > 0 && effectiveCeiling && amountNum > 0
      ? evaluateInvoiceTolerance({
          invoiceTotal: amountNum,
          base: effectiveCeiling,
          tolerancePercent,
          priorInvoiced,
          fullyReceived: !hasShortfall,
        })
      : null;
  const needsToleranceReason = toleranceOutcome?.kind === "exception";

  // Inputs for the advisory invoice check card
  const vendorNameForCheck = vendors.find((v) => v.id === vendorId)?.name ?? null;
  const gstNum = parseFloat(gstAmount);
  const enteredForCheck = useMemo(
    () => ({
      invoiceNumber,
      invoiceDate,
      vendorName: vendorNameForCheck,
      amount: isFinite(amountNum) && amountNum > 0 ? amountNum : null,
      gstAmount: isFinite(gstNum) && gstNum > 0 ? gstNum : null,
    }),
    [invoiceNumber, invoiceDate, vendorNameForCheck, amountNum, gstNum],
  );
  const checkCeiling = effectiveCeiling ? effectiveCeiling * (1 + tolerancePercent / 100) : null;
  // The invoice check's findings, echoed on the amount field and the Save button so they aren't missed
  const invoiceFindings = useMemo(
    () =>
      invoiceCheck.status === "ok"
        ? checkInvoice({ extracted: invoiceCheck.extracted, entered: enteredForCheck, poCeiling: checkCeiling })
        : [],
    [invoiceCheck, enteredForCheck, checkCeiling],
  );
  const amountCheckFinding = invoiceFindings.find((f) => f.code === "amount_looks_gst_inclusive" || f.code === "amount_differs_subtotal");

  // Inline real-time error shown below the amount field
  const amountError: string | null = (() => {
    if (!totalAmount || isNaN(amountNum) || amountNum <= 0) return null;
    if (tolerancePercent > 0) return null;
    if (hasShortfall && amountNum > receivedValue!) {
      return `Exceeds received value of ${formatCurrency(receivedValue!)} — only ${formatCurrency(receivedValue!)} of goods received out of PO value ${formatCurrency(poData!.total_ordered_amount)}.`;
    }
    if (poData && poData.total_ordered_amount > 0 && amountNum > Number(poData.total_ordered_amount)) {
      return `Exceeds PO value of ${formatCurrency(poData.total_ordered_amount)}.`;
    }
    return null;
  })();

  const showAccount = !!vendorId && !showElectricity;
  const invoiceAccountNumbers = useMemo(
    () => (invoiceCheck.status === "ok" ? invoiceCheck.extracted.accountNumbers ?? [] : []),
    [invoiceCheck],
  );
  const billAccount = useBillAccount({
    vendorId,
    poId,
    enabled: showAccount,
    amount: isFinite(amountNum) && amountNum > 0 ? amountNum : null,
    invoiceNumbers: invoiceAccountNumbers,
    preselectAccountId: presetAccountId,
  });

  // AMC invoices and repair bills: a person approves every one, and the invoice number is required.
  const isAmcOrRepair = poData?.po_type === "service" || !!repairInfo;

  const verdict: Verdict = (() => {
    const base = billAccount.verdict;
    if (base.kind === "auto" && deductionDrafts.length > 0) return { kind: "manual", message: "A deduction is claimed on this bill." };
    if (base.kind === "auto" && needsToleranceReason) return { kind: "manual", message: "The amount is outside the purchase order's tolerance." };
    if (base.kind === "auto" && isAmcOrRepair) return { kind: "manual", message: "Every AMC and repair bill needs approval." };
    return base;
  })();

  const validate = (): string | null => {
    if (!vendorId) return "Please select a vendor";
    if (!poId && !companyId) return "Select which company this bill is for";
    if (isAmcOrRepair && !invoiceNumber.trim()) return "Enter the vendor's invoice number. It is required on every AMC and repair bill";
    if (!invoiceDate) return "Invoice date is required";
    const amount = parseFloat(totalAmount);
    if (!totalAmount || isNaN(amount) || amount <= 0) return "Invoice amount must be greater than 0";
    if (amountError) return amountError;
    if (needsToleranceReason && !toleranceReason.trim()) return "Add a reason for the difference from the PO value";
    const gst = parseFloat(gstAmount) || 0;
    const maxGst = Math.round(amount * 0.28 * 100) / 100;
    if (gst > maxGst) return `GST amount (₹${gst.toLocaleString("en-IN")}) cannot exceed 28% of the invoice base (max ₹${maxGst.toLocaleString("en-IN")})`;
    // File is mandatory when linked to a PO
    if (poId && !invoiceFile) return "Please upload the vendor invoice file";
    if (showElectricity && !elecStatus.ok) return elecStatus.reason ?? "Choose the location this electricity bill is for";
    if (billAccount.problem) return billAccount.problem;
    for (const d of deductionDrafts) {
      const problem = draftProblem(d);
      if (problem) return `Deduction: ${problem}`;
    }
    return null;
  };

  // Findings from the invoice check get one pause at Save — a guide, never a block ("Save anyway").
  const [findingsConfirmOpen, setFindingsConfirmOpen] = useState(false);
  const [preApprovedOpen, setPreApprovedOpen] = useState(false);

  const handleSave = () => {
    const err = validate();
    if (err) { toast.error(err, { duration: 6000 }); return; }
    // A bill that skips approval gets its own pause, which also lists any differences.
    if (verdict.kind === "auto") { setPreApprovedOpen(true); return; }
    if (invoiceFindings.length > 0) { setFindingsConfirmOpen(true); return; }
    void handleSubmit();
  };

  const handleSubmit = async () => {
    const err = validate();
    if (err) { toast.error(err, { duration: 6000 }); return; }

    setSubmitting(true);
    try {
      let invoiceFileUrl: string | null = null;

      // Upload file to Supabase Storage if provided
      if (invoiceFile) {
        const supabase = createBrowserClient();
        const ext = invoiceFile.name.split(".").pop() ?? "pdf";
        const filePath = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
        const { error: uploadError } = await supabase.storage
          .from("vendor-invoices")
          .upload(filePath, invoiceFile);

        if (uploadError) {
          toast.error(`File upload failed: ${uploadError.message}`);
          return;
        }

        const { data: urlData } = supabase.storage
          .from("vendor-invoices")
          .getPublicUrl(filePath);
        invoiceFileUrl = urlData.publicUrl;
      }

      let deductions: Awaited<ReturnType<typeof draftsToPayload>> = [];
      try {
        deductions = await draftsToPayload(deductionDrafts);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Could not upload the deduction files");
        return;
      }

      const payload = {
        po_id: poId ?? null,
        task_spend_pr_id: spendInfo ? spendId : null,
        amc_event_id: repairInfo ? repairId : null,
        company_id: companyId || null,
        vendor_id: vendorId,
        invoice_number: invoiceNumber.trim() || null,
        invoice_date: invoiceDate,
        due_date: dueDate || null,
        total_amount: parseFloat(totalAmount),
        gst_amount: parseFloat(gstAmount) || 0,
        notes: notes.trim() || null,
        invoice_file_url: invoiceFileUrl,
        invoice_check: invoiceCheck.status === "ok" ? buildInvoiceCheckRecord(invoiceCheck.extracted, invoiceFindings) : null,
        replaces_bill_id: replacesBill?.id ?? null,
        deductions,
        ...billAccount.payload,
        ...(needsToleranceReason ? { tolerance_exception_reason: toleranceReason.trim() } : {}),
        ...(showElectricity
          ? {
              location_id: elec.location_id || null,
              connection_id: elec.connection_id || null,
              consumer_number: elec.consumer_number.trim() || null,
              printed_name: elec.printed_name.trim() || null,
              acknowledge_mismatch: elec.acknowledge_mismatch,
              remember_name: elec.remember_name,
            }
          : {}),
      };

      const res = await fetch("/api/procurement/bills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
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
      router.push(`/procurement/bills/${json.data.id}`);
    } finally {
      setSubmitting(false);
    }
  };

  if (loadingPo) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-2xl mx-auto">
      {/* Header */}
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={() => router.back()}>
          <ChevronLeft className="h-5 w-5" />
        </Button>
        <div>
          <h1 className="text-2xl font-bold">Vendor Invoice</h1>
          <p className="text-sm text-muted-foreground">
            {poData ? `Recording invoice for ${poData.po_number}` : "Record a vendor invoice"}
          </p>
        </div>
      </div>

      {/* PO context banner */}
      {poData && (
        <div className="rounded-lg border border-blue-200 bg-blue-50/50 px-4 py-3 text-sm text-blue-800">
          Recording invoice for PO <strong>{poData.po_number}</strong>.
          {Number(poData.total_ordered_amount) > 0 && (
            <> PO value: <strong>{formatCurrency(poData.total_ordered_amount)}</strong>.</>
          )}
        </div>
      )}

      {/* Replacement banner — when replacing a previously rejected bill */}
      {replacesBill && (
        <div className="rounded-lg border border-orange-200 bg-orange-50 px-4 py-3 text-sm text-orange-900 flex items-start gap-3">
          <FileText className="h-4 w-4 flex-shrink-0 mt-0.5 text-orange-600" />
          <div>
            <p className="font-medium">
              Replacing rejected invoice <span className="font-mono">{replacesBill.bill_number}</span>
            </p>
            {replacesBill.rejection_reason && (
              <p className="text-xs text-orange-800 mt-0.5">
                Original rejection: &ldquo;{replacesBill.rejection_reason}&rdquo;
              </p>
            )}
            <p className="text-xs text-orange-800 mt-1">
              The new invoice will be linked to {replacesBill.bill_number} for full lineage tracking.
            </p>
          </div>
        </div>
      )}

      {/* Shortfall warning */}
      {hasShortfall && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 flex items-start gap-3">
          <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5 text-amber-600" />
          <div>
            <strong>Delivery shortfall detected.</strong> Only goods worth{" "}
            <strong>{formatCurrency(receivedValue!)}</strong> have been received out of the PO value of{" "}
            <strong>{formatCurrency(poData!.total_ordered_amount)}</strong>. The invoice amount should not exceed{" "}
            <strong>{formatCurrency(receivedValue!)}</strong>{tolerancePercent > 0 ? ` (± ${tolerancePercent}% allowed)` : ""}.
          </div>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Invoice Details</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {!poId && !replacesId && !presetAccountId && <RecurringBillCard context="bill" />}
          {/* Vendor */}
          <div className="space-y-1.5">
            <Label htmlFor="vendor">Vendor <span className="text-red-500">*</span></Label>
            <Select
              value={vendorId || "__none__"}
              onValueChange={(v) => { if (!vendorLocked) setVendorId(v === "__none__" ? "" : v); }}
              disabled={vendorLocked}
            >
              <SelectTrigger id="vendor" className={vendorLocked ? "bg-muted/50" : ""}>
                <SelectValue placeholder="Select vendor" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">Select a vendor…</SelectItem>
                {vendors.map((v) => (
                  <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {vendorLocked && (
              <p className="text-xs text-muted-foreground">Vendor is locked to the linked purchase order</p>
            )}
          </div>

          {/* Steer AMC invoices to the guided per-cycle flow instead of a standalone bill */}
          {!amcBannerDismissed && vendorAmcPos.length > 0 && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-sm text-blue-900 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium">
                  This vendor has {vendorAmcPos.length} active AMC contract{vendorAmcPos.length > 1 ? "s" : ""}
                </p>
                <p className="text-xs mt-0.5 text-blue-800">
                  If this invoice is for a service cycle, record it from the contract instead —
                  a standalone bill here skips the service report requirement and won&apos;t count
                  against the cycle limit.
                </p>
                <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1.5">
                  {vendorAmcPos.map((po) => (
                    <Link
                      key={po.id}
                      href={`/procurement/orders/${po.id}`}
                      target="_blank"
                      className="text-xs font-mono text-blue-700 hover:underline"
                    >
                      {po.po_number} →
                    </Link>
                  ))}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAmcBannerDismissed(true)}
                className="text-blue-500 hover:text-blue-700 shrink-0"
                aria-label="Dismiss"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {showAccount && (
            <BillAccountFields accounts={billAccount.accounts} value={billAccount.value} onChange={billAccount.setValue} locked={billAccount.locked} />
          )}

          {repairInfo && (
            <p className="text-sm rounded-md border border-purple-300 bg-purple-50 px-3 py-2">
              This is the vendor&apos;s <strong>repair bill</strong> for a breakdown on <strong>{repairInfo.po_number}</strong> that the AMC does not cover: {repairInfo.issue_description}. It is separate from the contract&apos;s service invoices.
            </p>
          )}
          {repairInfo && <WhatHappens action="repairBill" />}

          {spendInfo && (
            <p className="text-sm rounded-md border border-teal-300 bg-teal-50 px-3 py-2">
              This bill pays task spend <strong>{spendInfo.pr_number}</strong>
              {spendInfo.issue_number ? <> on <strong>{spendInfo.issue_number}</strong></> : null}, approved without a purchase order.
            </p>
          )}

          {/* Company */}
          <div className="space-y-1.5">
            <Label htmlFor="company">Company <span className="text-red-500">*</span></Label>
            {poId ? (
              <p className="text-sm rounded-md border bg-muted/50 px-3 py-2">
                Company: <strong>{poData?.companies?.brand_name ?? "—"}</strong>
              </p>
            ) : (
              <Select
                value={companyId || "__none__"}
                onValueChange={(v) => setCompanyId(v === "__none__" ? "" : v)}
              >
                <SelectTrigger id="company">
                  <SelectValue placeholder="Select company" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Select a company…</SelectItem>
                  {companies.map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.brand_name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {poId && (
              <p className="text-xs text-muted-foreground">Company is inherited from the linked purchase order</p>
            )}
          </div>

          {showElectricity && (
            <ElectricityBillFields vendorId={vendorId} companyId={companyId} value={elec} onChange={setElec} onStatus={setElecStatus} onRequestCompany={setCompanyId} />
          )}

          {/* Duplicate-invoice warning (Finance Intelligence) */}
          {(hasExactDuplicate || (!duplicateDismissed && duplicates.length > 0)) && (
            <div className={`rounded-lg border p-3 space-y-2 ${
              hasExactDuplicate
                ? "border-red-400 bg-red-50"
                : "border-amber-300 bg-amber-50"
            }`}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <AlertCircle className={`h-4 w-4 shrink-0 mt-0.5 ${hasExactDuplicate ? "text-red-600" : "text-amber-600"}`} />
                  <div className="min-w-0">
                    <p className={`text-sm font-semibold ${hasExactDuplicate ? "text-red-900" : "text-amber-900"}`}>
                      {hasExactDuplicate ? "Duplicate invoice — submission blocked" : `Possible duplicate${duplicates.length > 1 ? "s" : ""} found`}
                    </p>
                    <p className={`text-xs mt-0.5 ${hasExactDuplicate ? "text-red-700" : "text-amber-700"}`}>
                      {hasExactDuplicate
                        ? "This invoice number already exists for this vendor. Open the existing bill below to check before creating another."
                        : "A bill matching these details already exists for this vendor. Review before saving."}
                    </p>
                  </div>
                </div>
                {!hasExactDuplicate && (
                  <button
                    type="button"
                    onClick={() => setDuplicateDismissed(true)}
                    className="text-xs text-amber-700 hover:text-amber-900 shrink-0"
                    aria-label="Dismiss"
                  >
                    Dismiss
                  </button>
                )}
              </div>
              <div className="space-y-1 mt-2">
                {duplicates.map((d) => (
                  <div
                    key={d.bill_id}
                    className="flex items-center justify-between gap-2 bg-white/60 rounded px-2 py-1.5 text-xs"
                  >
                    <div className="flex flex-wrap items-baseline gap-x-2 min-w-0">
                      <Link
                        href={`/procurement/bills/${d.bill_id}`}
                        target="_blank"
                        className="font-mono font-medium text-amber-900 hover:underline"
                      >
                        {d.bill_number}
                      </Link>
                      <span className="text-amber-700">{formatCurrency(d.total_amount)}</span>
                      <span className="text-amber-600">{d.invoice_date}</span>
                      <span className="text-amber-700 text-[10px]">· {d.match_reason}</span>
                    </div>
                    <span className="text-amber-900 font-semibold tabular-nums text-[10px] shrink-0">
                      {Math.round(d.similarity_score * 100)}% match
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ── Finance Intelligence hints (Day 3-5) ────────────────────────── */}

          {/* PO cumulative warning */}
          {/* On a flexible PO the tolerance message under the amount says it better than a blanket "over budget". */}
          {hints?.po_cumulative?.is_warning && !(tolerancePercent > 0 && hints.po_cumulative.is_over_budget) && (
            <div className={`rounded-lg border px-3 py-2.5 text-sm flex items-start gap-2.5 ${
              hints.po_cumulative.is_over_budget
                ? "border-red-300 bg-red-50 text-red-900"
                : "border-amber-200 bg-amber-50 text-amber-900"
            }`}>
              <PackageSearch className={`h-4 w-4 shrink-0 mt-0.5 ${hints.po_cumulative.is_over_budget ? "text-red-600" : "text-amber-600"}`} />
              <div>
                <p className="font-medium text-xs">
                  {hints.po_cumulative.is_over_budget
                    ? "Over budget — this bill exceeds the PO value"
                    : `PO ${hints.po_cumulative.consumed_pct}% consumed after this bill`}
                </p>
                <p className="text-xs mt-0.5 text-current/70">
                  Existing: {formatCurrency(hints.po_cumulative.consumed_amount)}
                  {hints.po_cumulative.existing_bill_count > 0 && ` across ${hints.po_cumulative.existing_bill_count} bill${hints.po_cumulative.existing_bill_count !== 1 ? "s" : ""}`}
                  {" · "}PO value: {formatCurrency(hints.po_cumulative.po_value)}
                  {" · "}
                  {hints.po_cumulative.remaining_after >= 0
                    ? `Remaining: ${formatCurrency(hints.po_cumulative.remaining_after)}`
                    : `Over by: ${formatCurrency(Math.abs(hints.po_cumulative.remaining_after))}`}
                </p>
              </div>
            </div>
          )}

          {/* Amount anomaly warning */}
          {!anomalyDismissed && hints?.amount_anomaly?.is_anomaly && (
            <div className="rounded-lg border border-orange-300 bg-orange-50 px-3 py-2.5 text-sm flex items-start justify-between gap-2">
              <div className="flex items-start gap-2.5 min-w-0">
                <TrendingUp className="h-4 w-4 text-orange-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium text-xs text-orange-900">Unusually high amount for this vendor</p>
                  <p className="text-xs text-orange-800 mt-0.5">
                    {hints.amount_anomaly.reason}
                    {" — "}avg is {formatCurrency(hints.amount_anomaly.baseline_average)} across {hints.amount_anomaly.baseline_count} bills
                  </p>
                </div>
              </div>
              <button type="button" onClick={() => setAnomalyDismissed(true)}
                className="text-orange-700 hover:text-orange-900 shrink-0 text-xs">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="invoice_number">
                Invoice Number
                {isAmcOrRepair && <span className="text-red-500"> *</span>}
                {checkingDuplicates && (
                  <span className="ml-2 text-[10px] text-muted-foreground inline-flex items-center gap-1">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Checking for duplicates…
                  </span>
                )}
              </Label>
              <Input
                id="invoice_number"
                placeholder="Vendor's invoice #"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="total_amount">
                Invoice Amount (₹) <span className="text-red-500">*</span>
              </Label>
              <Input
                id="total_amount"
                type="number"
                min="0.01"
                max={tolerancePercent > 0 ? undefined : (effectiveCeiling ?? undefined)}
                step="0.01"
                placeholder="0.00"
                value={totalAmount}
                onChange={(e) => setTotalAmount(e.target.value)}
                className={amountError ? "border-red-500 focus-visible:ring-red-500" : amountCheckFinding ? "border-amber-400 bg-amber-50 focus-visible:ring-amber-400" : ""}
              />
              {!amountError && amountCheckFinding && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-amber-800">
                  <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0" />
                  <span className="flex-1 min-w-[10rem]">
                    {amountCheckFinding.code === "amount_looks_gst_inclusive"
                      ? "Looks GST-inclusive — this field takes the amount before GST."
                      : "Differs from the pre-GST amount on the uploaded invoice."}
                  </span>
                  {amountCheckFinding.suggestion && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-6 bg-white px-2 text-xs"
                      onClick={() => applyInvoiceSuggestion("amount", amountCheckFinding.suggestion!.value)}
                    >
                      {amountCheckFinding.suggestion.label}
                    </Button>
                  )}
                </div>
              )}
              {amountError ? (
                <p className="text-xs text-red-600 flex items-start gap-1">
                  <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
                  {amountError}
                </p>
              ) : tolerancePercent > 0 && effectiveCeiling ? (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    PO is flexible ± {tolerancePercent}% on {formatCurrency(effectiveCeiling)} ({hasShortfall ? "received value" : "PO value"}) — accepts{" "}
                    {formatCurrency(effectiveCeiling * (1 - tolerancePercent / 100))} to {formatCurrency(effectiveCeiling * (1 + tolerancePercent / 100))}.
                  </p>
                  {toleranceOutcome?.kind === "within" && (
                    <p className="text-xs text-green-700 rounded bg-green-50 border border-green-200 px-2 py-1.5">
                      {priorInvoiced > 0 ? "Invoiced total on this PO would be " : "This is "}{toleranceOutcome.variancePercent}% above the PO value — inside the agreed ± {tolerancePercent}%. Follows the normal approval path; the difference is recorded.
                    </p>
                  )}
                  {toleranceOutcome?.kind === "exception" && (
                    <div className="rounded border border-amber-200 bg-amber-50 px-2 py-1.5 space-y-1.5">
                      <p className="text-xs text-amber-800 flex items-start gap-1">
                        <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
                        {priorInvoiced > 0 ? "Invoiced total on this PO would be " : "This is "}{Math.abs(toleranceOutcome.variancePercent)}% {toleranceOutcome.direction === "above" ? "above" : "below"} the PO value — outside the agreed ± {tolerancePercent}%. This needs special approval from an admin.
                      </p>
                      <Input
                        value={toleranceReason}
                        onChange={(e) => setToleranceReason(e.target.value)}
                        placeholder="Why is the invoice different? (required)"
                        className="bg-white"
                      />
                    </div>
                  )}
                </div>
              ) : effectiveCeiling !== null && effectiveCeiling > 0 ? (
                <p className="text-xs text-muted-foreground">
                  Max: {formatCurrency(effectiveCeiling)} ({hasShortfall ? "proportionate received value" : "PO value"})
                </p>
              ) : null}
            </div>

            {/* GST Amount */}
            <div className="space-y-1.5">
              <Label htmlFor="gst_amount">GST Amount (₹)</Label>
              {(() => {
                const base = parseFloat(totalAmount) || 0;
                const gst = parseFloat(gstAmount) || 0;
                const maxGst = Math.round(base * 0.28 * 100) / 100;
                const isOver = base > 0 && gst > maxGst;
                return (
                  <>
                    <Input
                      id="gst_amount"
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="0.00"
                      value={gstAmount}
                      onChange={(e) => setGstAmount(e.target.value)}
                      className={isOver ? "border-red-500 focus-visible:ring-red-500" : ""}
                    />
                    {isOver ? (
                      <p className="text-xs text-red-600 flex items-start gap-1">
                        <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
                        GST cannot exceed 28% of invoice base (max ₹{maxGst.toLocaleString("en-IN", { minimumFractionDigits: 2 })})
                      </p>
                    ) : gst > 0 && base > 0 ? (
                      <p className="text-xs text-muted-foreground">
                        Base ₹{base.toLocaleString("en-IN", { minimumFractionDigits: 2 })} + GST ₹{gst.toLocaleString("en-IN", { minimumFractionDigits: 2 })} = Total payable ₹{(base + gst).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                      </p>
                    ) : null}
                  </>
                );
              })()}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="invoice_date">Invoice Date <span className="text-red-500">*</span></Label>
              <Input
                id="invoice_date"
                type="date"
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="due_date">Due Date</Label>
              <Input
                id="due_date"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
              {/* Due-date suggestion (due_date_learning) */}
              {!dueDateHintDismissed && hints?.due_date_suggestion && !dueDate && (
                <div className="flex items-center justify-between gap-2 rounded border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs text-blue-800">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Lightbulb className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                    <span>
                      Suggested: <strong>{hints.due_date_suggestion.date}</strong>
                      {" "}({hints.due_date_suggestion.net_days}d · {hints.due_date_suggestion.sample_size} bills)
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setDueDate(hints.due_date_suggestion!.date)}
                      className="font-medium text-blue-700 hover:text-blue-900 underline"
                    >Use</button>
                    <button type="button" onClick={() => setDueDateHintDismissed(true)}
                      className="text-blue-500 hover:text-blue-700">
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Invoice File Upload */}
          <div className="space-y-1.5">
            <Label>
              Invoice File{" "}
              {poId ? (
                <span className="text-red-500">*</span>
              ) : (
                <span className="text-muted-foreground text-xs">(optional)</span>
              )}
            </Label>
            {invoiceFile ? (
              <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2.5">
                <FileText className="h-4 w-4 text-primary flex-shrink-0" />
                <span className="text-sm flex-1 truncate">{invoiceFile.name}</span>
                <span className="text-xs text-muted-foreground">
                  {(invoiceFile.size / 1024).toFixed(0)} KB
                </span>
                <button
                  type="button"
                  onClick={removeFile}
                  className="ml-1 text-muted-foreground hover:text-destructive"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <div
                className="flex items-center justify-center rounded-md border-2 border-dashed border-muted-foreground/25 px-4 py-6 cursor-pointer hover:border-muted-foreground/50 transition-colors"
                onClick={() => fileInputRef.current?.click()}
              >
                <div className="text-center">
                  <Paperclip className="h-6 w-6 text-muted-foreground mx-auto mb-1" />
                  <p className="text-sm text-muted-foreground">
                    Click to upload invoice (PDF, JPG, PNG — max 10 MB)
                  </p>
                </div>
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.jpg,.jpeg,.png,.webp"
              className="sr-only"
              onChange={handleFileChange}
            />
            <InvoiceCheckCard state={invoiceCheck} entered={enteredForCheck} poCeiling={checkCeiling} onApply={applyInvoiceSuggestion} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="notes">Notes</Label>
            <Textarea
              id="notes"
              placeholder="Any additional notes..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              onFocus={() => setNotesFocused(true)}
              onBlur={() => setTimeout(() => setNotesFocused(false), 150)}
              rows={2}
            />
            {/* Past-notes suggestion chips (description_templates) */}
            {notesFocused && noteSuggestions.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {noteSuggestions.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault(); // keep textarea focused
                      setNotes(s);
                      setNoteSuggestions([]);
                    }}
                    className="text-xs bg-muted hover:bg-muted/70 border border-border rounded-full px-2.5 py-1 text-foreground/80 transition-colors text-left max-w-[280px] truncate"
                    title={s}
                  >
                    {s}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Batch-date suggestion (batch_date_suggestion) */}
          {hints?.batch_suggestion && (
            <div className="flex items-center gap-2 rounded border border-green-200 bg-green-50 px-2.5 py-2 text-xs text-green-800">
              <CalendarClock className="h-3.5 w-3.5 text-green-600 shrink-0" />
              <span>
                <strong>Payment batch:</strong> This vendor&apos;s bills are usually paid on the{" "}
                <strong>{hints.batch_suggestion.batch_type === "immediate" ? "same day" : hints.batch_suggestion.batch_type}</strong>
                {" "}({hints.batch_suggestion.frequency}/{hints.batch_suggestion.sample_size} bills).
                {" "}This will be set automatically on approval.
              </span>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Discounts &amp; credit notes <span className="text-xs font-normal text-muted-foreground">(optional)</span></CardTitle>
        </CardHeader>
        <CardContent>
          <BillDeductionsEditor
            drafts={deductionDrafts}
            onChange={setDeductionDrafts}
            gstRatePercent={(() => {
              const base = parseFloat(totalAmount);
              const gst = parseFloat(gstAmount);
              return base > 0 && gst > 0 ? Math.round((gst / base) * 10000) / 100 : 0;
            })()}
            billTotal={parseFloat(totalAmount) || 0}
            billGst={parseFloat(gstAmount) || 0}
          />
        </CardContent>
      </Card>

      {/* A verdict before the read finishes would wrongly say the account number is missing. */}
      {readingInvoice ? (
        <p className="text-sm text-muted-foreground">Reading the invoice…</p>
      ) : (
        <ApprovalVerdict verdict={verdict} />
      )}

      <div className="flex flex-col items-end gap-2">
        {invoiceFindings.length > 0 && (
          <p className="flex items-start gap-1.5 text-xs text-amber-800 rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 max-w-md">
            <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 mt-0.5" />
            <span>
              The uploaded invoice differs from what you entered in {invoiceFindings.length} {invoiceFindings.length === 1 ? "place" : "places"} — check the
              invoice review above. This is a guide only; you can still save.
            </span>
          </p>
        )}
        <Button
          onClick={handleSave}
          disabled={submitting || readingInvoice || !!amountError || hasExactDuplicate}
          size="lg"
          className={invoiceFindings.length > 0 ? "bg-amber-600 hover:bg-amber-700 text-white" : undefined}
        >
          {submitting ? (
            <><Loader2 className="h-4 w-4 animate-spin mr-2" /> Saving…</>
          ) : readingInvoice ? (
            <><Loader2 className="h-4 w-4 animate-spin mr-2" /> Reading invoice…</>
          ) : (
            "Save Vendor Invoice"
          )}
        </Button>
      </div>

      <PreApprovedConfirm
        open={preApprovedOpen}
        onOpenChange={setPreApprovedOpen}
        onConfirm={() => { setPreApprovedOpen(false); void handleSubmit(); }}
        amount={parseFloat(totalAmount) || 0}
        gst={parseFloat(gstAmount) || 0}
        batchType={billAccount.rule?.default_batch_type}
        notes={invoiceFindings.map((f) => f.message)}
      />

      <Dialog open={findingsConfirmOpen} onOpenChange={setFindingsConfirmOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-800">
              <AlertTriangle className="h-5 w-5" /> Check before saving
            </DialogTitle>
            <DialogDescription>
              The uploaded invoice differs from what you entered. This is a guide only — you can still save.
            </DialogDescription>
          </DialogHeader>
          <ul className="space-y-2 text-sm">
            {invoiceFindings.map((f) => (
              <li key={f.code} className="flex items-start gap-2 rounded border border-amber-200 bg-amber-50 px-2.5 py-2 text-amber-900">
                <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" />
                <span>{f.message}</span>
              </li>
            ))}
          </ul>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" onClick={() => setFindingsConfirmOpen(false)}>Go back and review</Button>
            <Button
              className="bg-amber-600 hover:bg-amber-700 text-white"
              onClick={() => { setFindingsConfirmOpen(false); void handleSubmit(); }}
            >
              Save anyway
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function NewVendorBillPage() {
  return (
    <Suspense fallback={
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    }>
      <NewVendorBillForm />
    </Suspense>
  );
}
