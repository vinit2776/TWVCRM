"use client";

import { useState, useEffect, useCallback, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronLeft, Info, ChevronDown, ChevronUp, Wrench, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { toast } from "sonner";
import {
  SERVICE_PO_BILLING_CYCLES, BILLING_CYCLE_LABELS, BILLING_CYCLE_MONTHS,
  type ServicePoBillingCycle,
  PO_ADVANCE_PAYMENT_MODE_LABELS,
} from "@/lib/constants";
import { formatCurrency, preventEnterSubmit } from "@/lib/utils";
import { AmcCycleVisitSummary } from "@/components/procurement/amc-cycle-visit-summary";
import { cyclesBetween, contractTotal, cycleFromUnit, CYCLE_COST_LABEL, CYCLE_UNIT_LABEL } from "@/lib/procurement/amc-billing";
import type { ProcurementVendor, FacilityAsset, Company } from "@/types";

function addMonths(dateStr: string, months: number): string {
  const d = new Date(dateStr);
  d.setMonth(d.getMonth() + months);
  return d.toISOString().split("T")[0];
}

function getCycleEndDate(start: string, cycle: string): string {
  const months = BILLING_CYCLE_MONTHS[cycle] ?? 1;
  const d = new Date(start);
  d.setMonth(d.getMonth() + months);
  d.setDate(d.getDate() - 1);
  return d.toISOString().split("T")[0];
}

function NewServicePOForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [saving, setSaving] = useState(false);

  const [vendors, setVendors] = useState<ProcurementVendor[]>([]);
  const [assets, setAssets] = useState<FacilityAsset[]>([]);

  const [vendorId, setVendorId] = useState("");
  const [customName, setCustomName] = useState("");
  const [locationId, setLocationId] = useState("");
  const [locations, setLocations] = useState<{ id: string; name: string }[]>([]);

  // Company — inherited (read-only) from the linked MR when created from one;
  // otherwise a required selector for this standalone service PO.
  const [companies, setCompanies] = useState<Company[]>([]);
  const [companyId, setCompanyId] = useState("");
  const [inheritedCompany, setInheritedCompany] = useState<Pick<Company, "id" | "name" | "brand_name"> | null>(null);
  const [serviceStartDate, setServiceStartDate] = useState(new Date().toISOString().split("T")[0]);
  const [billingCycle, setBillingCycle] = useState<string>("monthly");
  const [cycleCount, setCycleCount] = useState("12");
  const [unitCost, setUnitCost] = useState("");
  const [gstRate, setGstRate] = useState("18");
  const [notes, setNotes] = useState("");
  const [paymentTerms, setPaymentTerms] = useState("");
  const [termsAndConditions, setTermsAndConditions] = useState("");

  // Advance payment
  const [advanceRequired, setAdvanceRequired] = useState(false);
  const [advanceExpanded, setAdvanceExpanded] = useState(false);
  const [advanceAmount, setAdvanceAmount] = useState("");
  const [advanceMode, setAdvanceMode] = useState("");
  const [advanceReference, setAdvanceReference] = useState("");
  const [advanceNotes, setAdvanceNotes] = useState("");

  // AMC fields — pre-activate if URL param ?amc=1 or ?from_mr=<id> (always AMC)
  const fromMrId = searchParams.get("from_mr");
  // Which request line this PO is for (multi-asset AMC requests have one line per asset).
  const itemParam = searchParams.get("item");
  // Combined PO: several request lines (one asset each) ordered together as one PO.
  const itemsParam = searchParams.get("items");
  const combineIds = itemsParam ? itemsParam.split(",").filter(Boolean) : [];
  const isCombined = combineIds.length > 1;
  const [combinedAssets, setCombinedAssets] = useState<Array<{ id: string; name: string; asset_code: string | null; price: number }>>([]);
  const [prItemId, setPrItemId] = useState<string | null>(null);
  const isAmcFromUrl = searchParams.get("amc") === "1" || !!fromMrId;
  const [isAmc, setIsAmc] = useState(isAmcFromUrl);
  // AMC contracts may be paid monthly or quarterly. Default yearly so the
  // single-payment contract — still the common case — is unchanged.
  const [amcBillingCycle, setAmcBillingCycle] = useState<ServicePoBillingCycle>("yearly");
  const [amcCycleCountOverride, setAmcCycleCountOverride] = useState("");
  /** Cycles the request says were billed and settled before the contract was entered. */
  const [openingFromMr, setOpeningFromMr] = useState(0);
  const [sourceMrNumber, setSourceMrNumber] = useState<string | null>(null);
  const [amcContactExpanded, setAmcContactExpanded] = useState(true);
  const [termsExpanded, setTermsExpanded] = useState(false);
  const [amcCoverageType, setAmcCoverageType] = useState<"comprehensive" | "labour_only">("comprehensive");
  const [amcStartDate, setAmcStartDate] = useState("");
  const [amcEndDate, setAmcEndDate] = useState("");
  const [amcUnlimited, setAmcUnlimited] = useState(false);
  const [amcVisitsCovered, setAmcVisitsCovered] = useState("");
  const [amcContactName, setAmcContactName] = useState("");
  const [amcHelpline, setAmcHelpline] = useState("");
  const [amcContactEmail, setAmcContactEmail] = useState("");
  const [amcEscalationName, setAmcEscalationName] = useState("");
  const [amcEscalationPhone, setAmcEscalationPhone] = useState("");
  const [amcEscalation2Name, setAmcEscalation2Name] = useState("");
  const [amcEscalation2Phone, setAmcEscalation2Phone] = useState("");
  const [linkedAssetId, setLinkedAssetId] = useState("");

  function handleAmcStartDateChange(val: string) {
    setAmcStartDate(val);
    setServiceStartDate(val);
    if (val && !amcEndDate) {
      const d = new Date(val);
      d.setFullYear(d.getFullYear() + 1);
      d.setDate(d.getDate() - 1);
      setAmcEndDate(d.toISOString().split("T")[0]);
    }
  }

  function handleAssetSelect(assetId: string) {
    setLinkedAssetId(assetId);
    if (assetId) {
      const asset = assets.find((a) => a.id === assetId);
      if (asset && !customName) {
        setCustomName(`Annual Maintenance Contract — ${asset.name}`);
      }
    }
  }

  const fetchVendors = useCallback(async () => {
    const res = await fetch("/api/procurement/vendors?limit=100");
    if (res.ok) { const j = await res.json(); setVendors(j.data ?? []); }
  }, []);

  const fetchLocations = useCallback(async () => {
    const res = await fetch("/api/locations");
    if (res.ok) { const j = await res.json(); setLocations(j.data ?? []); }
  }, []);

  const fetchAssets = useCallback(async () => {
    const res = await fetch("/api/facility/assets?status=active");
    if (res.ok) { const j = await res.json(); setAssets(j.data ?? []); }
  }, []);

  useEffect(() => {
    fetchVendors();
    fetchLocations();
    fetchAssets();
  }, [fetchVendors, fetchLocations, fetchAssets]);

  // Companies — only relevant for a standalone service PO (no source MR). When
  // created from an MR, the company is inherited and not selectable here; see
  // the from-MR pre-fill effect below, which sets `inheritedCompany` instead.
  useEffect(() => {
    if (fromMrId) return;
    fetch("/api/companies")
      .then((r) => r.json())
      .then((j) => {
        const all: Company[] = j.data || [];
        setCompanies(all);
        if (!companyId && all.length > 0) setCompanyId(all[0].id);
      })
      .catch(() => setCompanies([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromMrId]);

  // Redirect legacy direct entry → unified MR flow. Allow the route only when
  // we're creating a PO from an approved MR (?from_mr=<id>) so the converter
  // page keeps working.
  useEffect(() => {
    if (!fromMrId) {
      router.replace("/procurement/requests/new?department=amc");
    }
  }, [fromMrId, router]);

  // Pre-fill from approved AMC MR (?from_mr=<id>). Runs once on mount.
  useEffect(() => {
    if (!fromMrId) return;
    fetch(`/api/procurement/requests/${fromMrId}`)
      .then((r) => r.json())
      .then((j) => {
        const pr = j.data;
        if (!pr) return;
        // Only AMC requests are ordered here — anything else is a goods PO.
        if (pr.department !== "amc") {
          toast.info("This isn't an AMC request — opening the goods PO form.");
          router.replace(`/procurement/orders/new?pr_id=${fromMrId}`);
          return;
        }
        setSourceMrNumber(pr.pr_number ?? null);
        if (pr.companies) setInheritedCompany(pr.companies);
        // The line this PO fulfils: the one asked for, the only one, or the next unordered one.
        const lines: Array<{ id: string; item_name?: string; unit?: string; quantity?: number; estimated_price?: number | null; linked_asset_id?: string | null; linked_asset?: { id: string; name: string; asset_code: string | null } | null; already_ordered_qty?: number }> =
          pr.purchase_request_items ?? [];
        const picked = isCombined ? lines.filter((l) => combineIds.includes(l.id)) : [];
        const mrItem = isCombined
          ? picked[0]
          : lines.find((l) => l.id === itemParam) ??
            (lines.length === 1 ? lines[0] : lines.find((l) => (l.already_ordered_qty ?? 0) < Number(l.quantity)) ?? lines[0]);
        if (mrItem && !isCombined) setPrItemId(mrItem.id);
        if (isCombined) {
          setCombinedAssets(
            picked.map((l) => ({
              id: l.linked_asset_id ?? l.id,
              name: l.linked_asset?.name ?? l.item_name ?? "Asset",
              asset_code: l.linked_asset?.asset_code ?? null,
              price: Number(l.estimated_price ?? 0),
            }))
          );
        }
        // Service identity
        if (isCombined) setCustomName(pr.service_item_name ?? "Annual Maintenance Contract");
        else if (lines.length > 1 && mrItem?.item_name) setCustomName(mrItem.item_name);
        else if (pr.service_item_name) setCustomName(pr.service_item_name);
        else if (lines[0]?.item_name) setCustomName(lines[0].item_name);
        if (pr.location_id) setLocationId(pr.location_id);
        const lineAsset = mrItem?.linked_asset_id ?? pr.linked_asset_id;
        if (lineAsset) setLinkedAssetId(lineAsset);
        // AMC coverage + dates
        if (pr.amc_coverage_type) setAmcCoverageType(pr.amc_coverage_type);
        if (pr.amc_start_date) {
          setAmcStartDate(pr.amc_start_date);
          setServiceStartDate(pr.amc_start_date);
        }
        if (pr.amc_end_date) setAmcEndDate(pr.amc_end_date);
        if (pr.amc_visits_covered == null) setAmcUnlimited(true);
        else setAmcVisitsCovered(String(pr.amc_visits_covered));
        // Frequency, cycle count and per-cycle cost all come off the MR's line item.
        // total_estimated_amount is the whole commitment, so using it as the unit
        // cost would multiply a monthly contract by its own cycle count.
        setAmcBillingCycle(cycleFromUnit(mrItem?.unit));
        // A contract that was already running stores only the cycles still to bill, even when that is one,
        // so the quantity must win over the count derived from the contract dates.
        const opening = Number(pr.opening_cycles ?? 0);
        setOpeningFromMr(opening);
        if (mrItem?.quantity && (Number(mrItem.quantity) > 1 || opening > 0)) {
          setAmcCycleCountOverride(String(mrItem.quantity));
        }
        if (isCombined) setUnitCost(String(Math.round(picked.reduce((sum, l) => sum + Number(l.estimated_price ?? 0), 0) * 100) / 100));
        else if (mrItem?.estimated_price) setUnitCost(String(mrItem.estimated_price));
        else if (lines.length <= 1 && pr.total_estimated_amount) setUnitCost(String(pr.total_estimated_amount));
        // Contacts
        if (pr.amc_contact_name) setAmcContactName(pr.amc_contact_name);
        if (pr.amc_helpline_number) setAmcHelpline(pr.amc_helpline_number);
        if (pr.amc_contact_email) setAmcContactEmail(pr.amc_contact_email);
        if (pr.amc_escalation_name) setAmcEscalationName(pr.amc_escalation_name);
        if (pr.amc_escalation_phone) setAmcEscalationPhone(pr.amc_escalation_phone);
        if (pr.amc_escalation2_name) setAmcEscalation2Name(pr.amc_escalation2_name);
        if (pr.amc_escalation2_phone) setAmcEscalation2Phone(pr.amc_escalation2_phone);
        // Advance — carry the request hint; admin still approves on the PO
        if (pr.advance_amount && Number(pr.advance_amount) > 0) {
          setAdvanceRequired(true);
          setAdvanceExpanded(true);
          setAdvanceAmount(String(pr.advance_amount));
          if (pr.advance_payment_mode) setAdvanceMode(pr.advance_payment_mode);
          if (pr.advance_notes) setAdvanceNotes(pr.advance_notes);
        }
        if (pr.notes) setNotes(pr.notes);
      })
      .catch(() => toast.error("Could not load source MR for pre-fill"));
  }, [fromMrId, itemParam, itemsParam, router]);

  const serviceItemName = customName;
  const cycleCountNum = parseInt(cycleCount) || 0;
  const unitCostNum = parseFloat(unitCost) || 0;
  const gstRateNum = parseFloat(gstRate) || 0;
  const totalAmount = cycleCountNum * unitCostNum;
  const gstAmount = Math.round(totalAmount * gstRateNum) / 100;
  const totalWithGst = totalAmount + gstAmount;
  // AMC cycle maths — derived from the contract period, overridable for odd terms.
  const amcDerivedCycles = cyclesBetween(amcStartDate, amcEndDate, amcBillingCycle);
  const amcCycleCount =
    amcCycleCountOverride.trim() !== "" && parseInt(amcCycleCountOverride) > 0
      ? parseInt(amcCycleCountOverride)
      : amcDerivedCycles ?? 1;
  const amcContractTotal = contractTotal(unitCostNum, amcCycleCount);
  const amcGstAmount = Math.round(amcContractTotal * gstRateNum) / 100;
  const amcTotalWithGst = amcContractTotal + amcGstAmount;

  const cycleSchedule = (() => {
    if (!serviceStartDate || !billingCycle || cycleCountNum <= 0) return [];
    const months = BILLING_CYCLE_MONTHS[billingCycle] ?? 1;
    return Array.from({ length: Math.min(cycleCountNum, 6) }, (_, i) => {
      const from = addMonths(serviceStartDate, i * months);
      const to = getCycleEndDate(from, billingCycle);
      return { cycle: i + 1, from, to };
    });
  })();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!vendorId) { toast.error("Vendor is required"); return; }
    if (!serviceItemName.trim()) { toast.error("Service description is required"); return; }
    if (!fromMrId && !companyId) { toast.error("Select which company this order is for"); return; }

    if (isAmc) {
      if (!linkedAssetId) { toast.error("Select the asset this AMC covers"); return; }
      if (!amcStartDate) { toast.error("Contract start date is required"); return; }
      if (!amcEndDate) { toast.error("Contract end date is required"); return; }
    } else {
      if (!serviceStartDate) { toast.error("Service start date is required"); return; }
      if (cycleCountNum < 1) { toast.error("Number of cycles must be at least 1"); return; }
    }

    if (unitCostNum <= 0) { toast.error(isAmc ? "Annual contract value must be greater than 0" : "Cost per cycle must be greater than 0"); return; }

    if (advanceRequired) {
      if (!advanceAmount || isNaN(parseFloat(advanceAmount)) || parseFloat(advanceAmount) <= 0) {
        toast.error("Advance amount must be a positive number"); return;
      }
      if (!advanceMode) { toast.error("Please select a payment mode for the advance"); return; }
      const poTotal = isAmc ? amcTotalWithGst : totalWithGst;
      if (poTotal > 0 && parseFloat(advanceAmount) > poTotal) {
        toast.error(`Advance amount (${formatCurrency(parseFloat(advanceAmount))}) cannot exceed the PO total (${formatCurrency(poTotal)})`);
        return;
      }
    }

    setSaving(true);
    try {
      const res = await fetch("/api/procurement/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          po_type: "service",
          ...(fromMrId
            ? { pr_id: fromMrId, ...(isCombined ? { pr_item_ids: combineIds } : prItemId ? { pr_item_id: prItemId } : {}) }
            : { company_id: companyId }),
          vendor_id: vendorId,
          location_id: locationId || undefined,
          service_item_name: serviceItemName.trim(),
          service_start_date: isAmc ? amcStartDate : serviceStartDate,
          billing_cycle: isAmc ? amcBillingCycle : billingCycle,
          cycle_count: isAmc ? amcCycleCount : cycleCountNum,
          unit_cost_per_cycle: unitCostNum,
          gst_rate: gstRateNum,
          notes: notes.trim() || undefined,
          payment_terms: paymentTerms.trim() || undefined,
          terms_and_conditions: termsAndConditions.trim() || undefined,
          advance_amount: advanceRequired && advanceAmount ? parseFloat(advanceAmount) : undefined,
          advance_payment_mode: advanceRequired && advanceMode ? advanceMode : undefined,
          advance_payment_reference: advanceRequired && advanceReference.trim() ? advanceReference.trim() : undefined,
          advance_notes: advanceRequired && advanceNotes.trim() ? advanceNotes.trim() : undefined,
          ...(isAmc ? {
            amc_start_date: amcStartDate || undefined,
            amc_end_date: amcEndDate || undefined,
            amc_visits_covered: !amcUnlimited && amcVisitsCovered ? parseInt(amcVisitsCovered) : undefined,
            amc_contact_name: amcContactName || undefined,
            amc_helpline_number: amcHelpline || undefined,
            amc_contact_email: amcContactEmail || undefined,
            amc_escalation_name: amcEscalationName || undefined,
            amc_escalation_phone: amcEscalationPhone || undefined,
            amc_escalation2_name: amcEscalation2Name || undefined,
            amc_escalation2_phone: amcEscalation2Phone || undefined,
            linked_asset_id: linkedAssetId || undefined,
            amc_coverage_type: amcCoverageType,
          } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        const err = typeof json.error === "string" ? json.error : Object.values(json.error ?? {}).flat().join(", ");
        toast.error(err || "Failed to create service PO");
        return;
      }
      toast.success(`Service PO created — ${json.data.po_number}`);
      router.push(`/procurement/orders/${json.data.id}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={() => router.push("/procurement/orders")}>
          <ChevronLeft className="h-5 w-5" />
        </Button>
        <div>
          <h1 className="text-2xl font-bold">{fromMrId ? "Create AMC PO from MR" : "New Service PO"}</h1>
          <p className="text-sm text-muted-foreground">
            {fromMrId
              ? `Pre-filled from approved Material Request${sourceMrNumber ? ` ${sourceMrNumber}` : ""} — review and confirm`
              : "Authorize a recurring service contract"}
          </p>
        </div>
      </div>

      {fromMrId && sourceMrNumber && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-800">
          <span className="mr-2 rounded bg-blue-100 px-2 py-0.5 text-xs font-medium">
            {isCombined ? `Combined service PO · ${combineIds.length} assets` : "Service PO · AMC"}
          </span>
          Creating PO from <span className="font-semibold">{sourceMrNumber}</span>. Asset, dates, contacts and advance are pre-filled from the MR. Select the vendor below to proceed.
          {inheritedCompany && (
            <div className="mt-1 text-xs text-blue-700">
              Company: <span className="font-medium">{inheritedCompany.brand_name}</span>
            </div>
          )}
          {openingFromMr > 0 && (
            <div className="mt-1 text-xs text-amber-800">
              This contract was already running: {openingFromMr} {CYCLE_UNIT_LABEL[amcBillingCycle]}{openingFromMr === 1 ? "" : "s"} {openingFromMr === 1 ? "was" : "were"} billed and paid before it was entered here,
              so this PO covers only the {amcCycleCount} still to bill.
            </div>
          )}
        </div>
      )}

      <form onSubmit={handleSubmit} onKeyDown={preventEnterSubmit} className="space-y-6">

        {/* Company — only selectable for a standalone service PO. When created
            from an MR, the company is inherited (shown read-only above). */}
        {!fromMrId && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Company</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-1.5">
                <Label htmlFor="company">Company <span className="text-red-500">*</span></Label>
                <Select value={companyId} onValueChange={setCompanyId}>
                  <SelectTrigger id="company">
                    <SelectValue placeholder="Select company" />
                  </SelectTrigger>
                  <SelectContent>
                    {companies.map((c) => (
                      <SelectItem key={c.id} value={c.id}>{c.brand_name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </CardContent>
          </Card>
        )}

        {/* ── Mode switcher — declare intent first ── */}
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => setIsAmc(false)}
            className={`rounded-lg border-2 px-4 py-3 text-left transition-colors ${
              !isAmc ? "border-primary bg-primary/5" : "border-border hover:border-primary/50"
            }`}
          >
            <p className="text-sm font-semibold">Regular Service</p>
            <p className="text-xs text-muted-foreground mt-0.5">Cleaning, security, generator, etc.</p>
          </button>
          <button
            type="button"
            onClick={() => setIsAmc(true)}
            className={`rounded-lg border-2 px-4 py-3 text-left transition-colors ${
              isAmc ? "border-primary bg-primary/5" : "border-border hover:border-primary/50"
            }`}
          >
            <div className="flex items-center gap-1.5 mb-0.5">
              <Wrench className={`h-3.5 w-3.5 ${isAmc ? "text-primary" : "text-muted-foreground"}`} />
              <p className="text-sm font-semibold">Annual Maintenance Contract</p>
            </div>
            <p className="text-xs text-muted-foreground">AMC for a specific asset (printer, AC, UPS…)</p>
          </button>
        </div>

        {isAmc ? (
          /* ════════════════════════════════════════
             AMC FLOW — asset-first ordering
             ════════════════════════════════════════ */
          <>
            {/* Card 1: Asset & Coverage */}
            <Card className="border-primary/20">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Asset &amp; Coverage</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {isCombined ? (
                <div className="space-y-1.5">
                  <Label>Assets covered</Label>
                  <div className="flex flex-wrap gap-2">
                    {combinedAssets.map((a) => (
                      <span key={a.id} className="rounded-md border bg-muted/40 px-2 py-1 text-sm">
                        {a.name}{a.asset_code ? ` (${a.asset_code})` : ""}
                      </span>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    One PO for all {combinedAssets.length} assets. Visits are counted per asset.
                  </p>
                </div>
                ) : (
                <div className="space-y-1.5">
                  <Label>Asset being covered *</Label>
                  <SearchableSelect
                    options={assets.map((a) => ({
                      value: a.id,
                      label: `${a.name}${a.asset_code ? ` (${a.asset_code})` : ""}${a.location ? ` — ${(a.location as { name: string }).name}` : ""}`,
                    }))}
                    value={linkedAssetId}
                    onValueChange={handleAssetSelect}
                    placeholder="Select asset"
                    searchPlaceholder="Search assets..."
                    emptyMessage="No assets found."
                  />
                  <p className="text-xs text-muted-foreground">The asset this AMC will cover.</p>
                </div>
                )}

                <div className="space-y-1.5">
                  <Label>Coverage Type *</Label>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setAmcCoverageType("comprehensive")}
                      className={`rounded-lg border-2 px-4 py-3 text-left transition-colors ${
                        amcCoverageType === "comprehensive"
                          ? "border-primary bg-primary/5"
                          : "border-border hover:border-primary/50"
                      }`}
                    >
                      <p className="text-sm font-semibold">Comprehensive</p>
                      <p className="text-xs text-muted-foreground mt-0.5">Parts + Labour covered</p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setAmcCoverageType("labour_only")}
                      className={`rounded-lg border-2 px-4 py-3 text-left transition-colors ${
                        amcCoverageType === "labour_only"
                          ? "border-primary bg-primary/5"
                          : "border-border hover:border-primary/50"
                      }`}
                    >
                      <p className="text-sm font-semibold">Labour Only</p>
                      <p className="text-xs text-muted-foreground mt-0.5">Service only, parts excluded</p>
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label>Service Description *</Label>
                  <Input
                    placeholder="e.g. Annual Maintenance Contract — Dell Laser Printer"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">Auto-filled from asset name — edit if needed.</p>
                </div>
              </CardContent>
            </Card>

            {/* Card 2: Vendor */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Vendor</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-1.5">
                  <Label>Vendor *</Label>
                  <SearchableSelect
                    options={vendors.map((v) => ({ value: v.id, label: v.name }))}
                    value={vendorId}
                    onValueChange={setVendorId}
                    placeholder="Select vendor"
                    searchPlaceholder="Search vendors..."
                    emptyMessage="No vendors found."
                  />
                </div>
              </CardContent>
            </Card>

            {/* Card 3: Contract Period & Cost */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Contract Period &amp; Cost</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label>Contract Start Date *</Label>
                    <Input
                      type="date"
                      value={amcStartDate}
                      onChange={(e) => handleAmcStartDateChange(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Contract End Date *</Label>
                    <Input
                      type="date"
                      value={amcEndDate}
                      min={amcStartDate || undefined}
                      onChange={(e) => setAmcEndDate(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">Auto-filled to 1 year — adjust if needed.</p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label>Payment Frequency *</Label>
                    <Select
                      value={amcBillingCycle}
                      onValueChange={(v) => setAmcBillingCycle(v as ServicePoBillingCycle)}
                    >
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {SERVICE_PO_BILLING_CYCLES.map((c) => (
                          <SelectItem key={c} value={c}>{BILLING_CYCLE_LABELS[c]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      How often the vendor invoices. This is separate from how often the vendor visits.
                      Each payment cycle needs one visit report before its invoice can be paid.
                    </p>
                  </div>
                  {amcBillingCycle !== "yearly" && (
                    <div className="space-y-1.5">
                      <Label>Number of {CYCLE_UNIT_LABEL[amcBillingCycle]}s</Label>
                      <Input
                        type="number"
                        min="1"
                        step="1"
                        value={amcCycleCountOverride}
                        onChange={(e) => setAmcCycleCountOverride(e.target.value)}
                        placeholder={amcDerivedCycles ? String(amcDerivedCycles) : "Set contract dates"}
                      />
                      <p className="text-xs text-muted-foreground">
                        {amcDerivedCycles
                          ? `From the contract period: ${amcDerivedCycles}. Leave blank to use it.`
                          : "Set the contract dates to derive this."}
                      </p>
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <Label>{CYCLE_COST_LABEL[amcBillingCycle]} (₹) *</Label>
                    <Input
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={unitCost}
                      onChange={(e) => setUnitCost(e.target.value)}
                      readOnly={isCombined}
                      placeholder="0.00"
                    />
                    <p className="text-xs text-muted-foreground">
                      {isCombined
                        ? `Sum of the ${combinedAssets.length} lines: ${combinedAssets.map((a) => formatCurrency(a.price)).join(" + ")}.`
                        : amcBillingCycle === "yearly"
                        ? "Total amount payable to vendor per year."
                        : `Amount the vendor invoices each ${CYCLE_UNIT_LABEL[amcBillingCycle]}.`}
                    </p>
                  </div>
                  <div className="space-y-1.5">
                    <Label>GST Rate</Label>
                    <Select value={gstRate} onValueChange={setGstRate}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="0">0% (Exempt)</SelectItem>
                        <SelectItem value="5">5%</SelectItem>
                        <SelectItem value="12">12%</SelectItem>
                        <SelectItem value="18">18%</SelectItem>
                        <SelectItem value="28">28%</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                {isAmc && (amcUnlimited || !!amcVisitsCovered) && (
                  <AmcCycleVisitSummary
                    cycles={amcCycleCount}
                    visits={amcUnlimited ? null : parseInt(amcVisitsCovered)}
                    unit={CYCLE_UNIT_LABEL[amcBillingCycle]}
                  />
                )}

                {unitCostNum > 0 && (
                  <div className="rounded-lg border border-blue-200 bg-blue-50/50 px-3 py-2.5 text-sm text-blue-800 space-y-1">
                    {amcCycleCount > 1 && (
                      <div className="flex justify-between text-blue-700">
                        <span>{amcCycleCount} × {formatCurrency(unitCostNum)} per {CYCLE_UNIT_LABEL[amcBillingCycle]}</span>
                        <span />
                      </div>
                    )}
                    <div className="flex justify-between">
                      <span>Contract Value</span>
                      <strong>{formatCurrency(amcContractTotal)}</strong>
                    </div>
                    {gstRateNum > 0 && (
                      <div className="flex justify-between text-blue-700">
                        <span>GST @{gstRateNum}%</span>
                        <span>{formatCurrency(amcGstAmount)}</span>
                      </div>
                    )}
                    <div className="flex justify-between border-t border-blue-200 pt-1 font-semibold">
                      <span>Total{gstRateNum > 0 ? " (incl. GST)" : ""}</span>
                      <span>{formatCurrency(amcTotalWithGst)}</span>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Card 4: AMC Service Contact (collapsible) */}
            <Card>
              <CardHeader
                className="flex flex-row items-center justify-between pb-3 cursor-pointer select-none"
                onClick={() => setAmcContactExpanded((v) => !v)}
              >
                <div className="flex items-center gap-2">
                  <CardTitle className="text-base">Service Contact</CardTitle>
                  <span className="text-xs text-muted-foreground">(recommended)</span>
                </div>
                {amcContactExpanded ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
              </CardHeader>
              {amcContactExpanded && (
                <CardContent className="space-y-4">
                  {(!amcContactName && !amcHelpline) && (
                    <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-800">
                      <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5 text-amber-600" />
                      <span>Add at least one contact detail before issuing the PO. You can save now and update later.</span>
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <Label>Service visits covered (how often the vendor comes)</Label>
                    <div className="flex items-center gap-3">
                      <Input
                        type="number"
                        min={1}
                        placeholder="e.g. 4"
                        value={amcUnlimited ? "" : amcVisitsCovered}
                        onChange={(e) => setAmcVisitsCovered(e.target.value)}
                        disabled={amcUnlimited}
                        className="w-32"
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
                  {/* L1 — Primary contact */}
                  <div>
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">L1 — Primary Contact</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label>Name</Label>
                        <Input
                          placeholder="e.g. Rajesh Kumar"
                          value={amcContactName}
                          onChange={(e) => setAmcContactName(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label>Phone / Helpline</Label>
                        <Input
                          placeholder="+91 98400 12345"
                          value={amcHelpline}
                          onChange={(e) => setAmcHelpline(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1.5 sm:col-span-2">
                        <Label>Email</Label>
                        <Input
                          type="email"
                          placeholder="amc@vendor.com"
                          value={amcContactEmail}
                          onChange={(e) => setAmcContactEmail(e.target.value)}
                        />
                      </div>
                    </div>
                  </div>

                  {/* L2 — Escalation contact */}
                  <div>
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">L2 — Escalation Contact</p>
                    <p className="text-xs text-muted-foreground mb-2">Call if L1 is unreachable or unresponsive.</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label>Name</Label>
                        <Input
                          placeholder="e.g. Suresh Manager"
                          value={amcEscalationName}
                          onChange={(e) => setAmcEscalationName(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label>Phone</Label>
                        <Input
                          placeholder="+91 98400 99999"
                          value={amcEscalationPhone}
                          onChange={(e) => setAmcEscalationPhone(e.target.value)}
                        />
                      </div>
                    </div>
                  </div>

                  {/* L3 — Second escalation */}
                  <div>
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">L3 — Second Escalation</p>
                    <p className="text-xs text-muted-foreground mb-2">Senior point of contact when L2 is also unavailable.</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label>Name</Label>
                        <Input
                          placeholder="e.g. Priya Director"
                          value={amcEscalation2Name}
                          onChange={(e) => setAmcEscalation2Name(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label>Phone</Label>
                        <Input
                          placeholder="+91 98400 77777"
                          value={amcEscalation2Phone}
                          onChange={(e) => setAmcEscalation2Phone(e.target.value)}
                        />
                      </div>
                    </div>
                  </div>
                </CardContent>
              )}
            </Card>

            {/* Terms (collapsible optional) */}
            <Card>
              <CardHeader
                className="flex flex-row items-center justify-between pb-3 cursor-pointer select-none"
                onClick={() => setTermsExpanded((v) => !v)}
              >
                <div className="flex items-center gap-2">
                  <CardTitle className="text-base">Terms &amp; Notes</CardTitle>
                  <span className="text-xs text-muted-foreground">(optional)</span>
                </div>
                {termsExpanded ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
              </CardHeader>
              {termsExpanded && (
                <CardContent className="space-y-4">
                  <div className="space-y-1.5">
                    <Label>Payment Terms</Label>
                    <Input value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} placeholder="e.g. Net 30" />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Notes</Label>
                    <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Internal notes..." />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Terms &amp; Conditions</Label>
                    <Textarea value={termsAndConditions} onChange={(e) => setTermsAndConditions(e.target.value)} rows={3} placeholder="Contract terms..." />
                  </div>
                </CardContent>
              )}
            </Card>
          </>
        ) : (
          /* ════════════════════════════════════════
             REGULAR SERVICE FLOW — unchanged
             ════════════════════════════════════════ */
          <>
            {/* Service Details */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Service Details</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <Label>Vendor *</Label>
                  <SearchableSelect
                    options={vendors.map((v) => ({ value: v.id, label: v.name }))}
                    value={vendorId}
                    onValueChange={setVendorId}
                    placeholder="Select vendor"
                    searchPlaceholder="Search vendors..."
                    emptyMessage="No vendors found."
                  />
                </div>

                <div className="space-y-1.5">
                  <Label>Service Description *</Label>
                  <Input
                    placeholder="e.g. Generator Maintenance, Security Service..."
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label>Location</Label>
                  <Select value={locationId} onValueChange={(v) => setLocationId(v === "_all" ? "" : v)}>
                    <SelectTrigger><SelectValue placeholder="All locations" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="_all">All locations</SelectItem>
                      {locations.map((l) => (
                        <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </CardContent>
            </Card>

            {/* Schedule & Cost */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Schedule &amp; Cost</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label>Service Start Date *</Label>
                    <Input
                      type="date"
                      value={serviceStartDate}
                      onChange={(e) => setServiceStartDate(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Billing Cycle *</Label>
                    <Select value={billingCycle} onValueChange={setBillingCycle}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {SERVICE_PO_BILLING_CYCLES.map((c) => (
                          <SelectItem key={c} value={c}>{BILLING_CYCLE_LABELS[c]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label>Number of Cycles *</Label>
                    <Input
                      type="number"
                      min="1"
                      value={cycleCount}
                      onChange={(e) => setCycleCount(e.target.value)}
                      placeholder="e.g. 12"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Cost per Cycle (₹) *</Label>
                    <Input
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={unitCost}
                      onChange={(e) => setUnitCost(e.target.value)}
                      placeholder="0.00"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>GST Rate</Label>
                    <Select value={gstRate} onValueChange={setGstRate}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="0">0% (Exempt)</SelectItem>
                        <SelectItem value="5">5%</SelectItem>
                        <SelectItem value="12">12%</SelectItem>
                        <SelectItem value="18">18%</SelectItem>
                        <SelectItem value="28">28%</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {unitCostNum > 0 && (
                  <div className="rounded-lg border border-blue-200 bg-blue-50/50 px-3 py-2.5 text-sm text-blue-800 space-y-1">
                    <div className="flex justify-between">
                      <span>Subtotal ({cycleCountNum} × {formatCurrency(unitCostNum)})</span>
                      <strong>{formatCurrency(totalAmount)}</strong>
                    </div>
                    {gstRateNum > 0 && (
                      <div className="flex justify-between text-blue-700">
                        <span>GST @{gstRateNum}%</span>
                        <span>{formatCurrency(gstAmount)}</span>
                      </div>
                    )}
                    <div className="flex justify-between border-t border-blue-200 pt-1 font-semibold">
                      <span>Total{gstRateNum > 0 ? " (incl. GST)" : ""}</span>
                      <span>{formatCurrency(totalWithGst)}</span>
                    </div>
                  </div>
                )}

                {cycleSchedule.length > 0 && (
                  <div>
                    <p className="text-xs font-medium text-muted-foreground mb-2 flex items-center gap-1">
                      <Info className="h-3 w-3" /> Expected cycle schedule (first {cycleSchedule.length} of {cycleCountNum})
                    </p>
                    <div className="rounded-md border overflow-hidden text-xs">
                      <table className="w-full">
                        <thead className="bg-muted/40">
                          <tr>
                            <th className="px-3 py-2 text-left font-medium">Cycle</th>
                            <th className="px-3 py-2 text-left font-medium">From</th>
                            <th className="px-3 py-2 text-left font-medium">To</th>
                            <th className="px-3 py-2 text-right font-medium">Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {cycleSchedule.map((c) => (
                            <tr key={c.cycle} className="border-t">
                              <td className="px-3 py-1.5">Cycle {c.cycle}</td>
                              <td className="px-3 py-1.5 text-muted-foreground">{c.from}</td>
                              <td className="px-3 py-1.5 text-muted-foreground">{c.to}</td>
                              <td className="px-3 py-1.5 text-right">{unitCostNum > 0 ? formatCurrency(unitCostNum) : "—"}</td>
                            </tr>
                          ))}
                          {cycleCountNum > 6 && (
                            <tr className="border-t bg-muted/20">
                              <td colSpan={4} className="px-3 py-1.5 text-center text-muted-foreground">
                                +{cycleCountNum - 6} more cycles...
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Terms */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Terms &amp; Notes</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <Label>Payment Terms</Label>
                  <Input value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} placeholder="e.g. Net 30" />
                </div>
                <div className="space-y-1.5">
                  <Label>Notes</Label>
                  <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Internal notes..." />
                </div>
                <div className="space-y-1.5">
                  <Label>Terms &amp; Conditions</Label>
                  <Textarea value={termsAndConditions} onChange={(e) => setTermsAndConditions(e.target.value)} rows={3} placeholder="Contract terms..." />
                </div>
              </CardContent>
            </Card>
          </>
        )}

        {/* Advance Payment — both modes */}
        <Card>
          <CardHeader
            className="flex flex-row items-center justify-between pb-3 cursor-pointer select-none"
            onClick={() => setAdvanceExpanded((v) => !v)}
          >
            <div className="flex items-center gap-2">
              <CardTitle className="text-base">Advance Payment</CardTitle>
              <span className="text-xs text-muted-foreground">(optional)</span>
            </div>
            {advanceExpanded ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
          </CardHeader>
          {advanceExpanded && (
            <CardContent className="space-y-4">
              <div className="flex items-center gap-2">
                <input
                  id="advance_required"
                  type="checkbox"
                  checked={advanceRequired}
                  onChange={(e) => {
                    setAdvanceRequired(e.target.checked);
                    if (!e.target.checked) {
                      setAdvanceAmount("");
                      setAdvanceMode("");
                      setAdvanceReference("");
                      setAdvanceNotes("");
                    }
                  }}
                  className="h-4 w-4 rounded border-gray-300"
                />
                <Label htmlFor="advance_required" className="cursor-pointer">Advance payment required for this order</Label>
              </div>

              {advanceRequired && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t">
                  <div className="space-y-1.5">
                    <Label htmlFor="advance_amount">Advance Amount (₹) <span className="text-red-500">*</span></Label>
                    <Input
                      id="advance_amount"
                      type="number"
                      min="0.01"
                      step="0.01"
                      placeholder="e.g. 5000"
                      value={advanceAmount}
                      onChange={(e) => setAdvanceAmount(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="advance_mode">Payment Mode <span className="text-red-500">*</span></Label>
                    <Select value={advanceMode || "__none__"} onValueChange={(v) => setAdvanceMode(v === "__none__" ? "" : v)}>
                      <SelectTrigger id="advance_mode">
                        <SelectValue placeholder="Select mode…" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">Select mode…</SelectItem>
                        {Object.entries(PO_ADVANCE_PAYMENT_MODE_LABELS).map(([k, label]) => (
                          <SelectItem key={k} value={k}>{label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="advance_reference">Reference No.</Label>
                    <Input
                      id="advance_reference"
                      placeholder="e.g. NEFT/20250318/001"
                      value={advanceReference}
                      onChange={(e) => setAdvanceReference(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="advance_notes">Notes</Label>
                    <Input
                      id="advance_notes"
                      placeholder="Any notes about this advance…"
                      value={advanceNotes}
                      onChange={(e) => setAdvanceNotes(e.target.value)}
                    />
                  </div>
                </div>
              )}
            </CardContent>
          )}
        </Card>

        <div className="flex justify-end gap-3">
          <Button type="button" variant="outline" onClick={() => router.push("/procurement/orders")}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Creating..." : "Create Service PO"}
          </Button>
        </div>
      </form>
    </div>
  );
}

export default function NewServicePOPage() {
  return (
    <Suspense fallback={
      <div className="flex items-center justify-center h-64">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      </div>
    }>
      <NewServicePOForm />
    </Suspense>
  );
}
