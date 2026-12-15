"use client";

import { useState, useEffect, useRef } from "react";
import { useCurrentUser } from "@/providers/current-user-provider";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus, Trash2, ChevronLeft, Search, Package, PenLine, AlertTriangle, FileUp, Paperclip, Wrench, ChevronDown, ChevronUp, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { ItemHistoryDialog } from "@/components/procurement/item-history-dialog";
import {
  PROCUREMENT_DEPARTMENTS, PROCUREMENT_DEPARTMENT_LABELS, PROCUREMENT_DEPARTMENT_EXAMPLES,
  PROCUREMENT_DEPARTMENT_COLORS, CENTER_SCOPED_DEPARTMENTS,
  ITEM_UNIT_GROUPS,
  ITEM_UNIT_LABELS,
  SERVICE_PO_BILLING_CYCLES, BILLING_CYCLE_LABELS, type ServicePoBillingCycle,
} from "@/lib/constants";
import { formatCurrency } from "@/lib/utils";
import { uploadQuotation } from "@/lib/procurement/upload-quotation";
import { cyclesBetween, cycleFromUnit, CYCLE_COST_LABEL, CYCLE_ITEM_UNIT, CYCLE_UNIT_LABEL } from "@/lib/procurement/amc-billing";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { PROPOSAL_CAP_TOLERANCE, proposalCapMessage } from "@/lib/procurement/proposal-cap";
import { RecurringBillCard } from "@/components/procurement/recurring-bill-shortcuts";
import { PriceToleranceField } from "@/components/procurement/price-tolerance-field";
import {
  emptyRequestAccount, RequestAccountField, requestAccountPayload, requestAccountProblem,
} from "@/components/procurement/request-account-field";
import type { ProcurementItem, Location, Company, ProcurementDepartment, ItemUnit, FacilityAsset, PurchaseRequest } from "@/types";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { AmcStepHeader, AmcReviewCard, AmcRunningNotice, AmcRunningStep } from "@/components/procurement/amc-wizard-parts";
import { AmcProposalCard } from "@/components/procurement/amc-proposal-card";
import type { PrefillAnswers, PrefillPlan } from "@/lib/procurement/amc-prefill";
import { useAmcOverlap } from "@/lib/procurement/use-amc-overlap";
import { AssetOverlapNote } from "@/components/procurement/asset-warnings";
import type { ExtractedAmcProposal } from "@/lib/procurement/proposal-extraction";
import { amcStepsFor, validateAmcStep, contractLengthText } from "@/lib/procurement/amc-wizard-steps";
import { cycleSchedule, maxSettledCycles, runningFigures, runningScheduleProblem, startedBefore } from "@/lib/procurement/amc-running";

interface LineItem {
  id: string; // local draft id (in edit mode, seeded from the existing row id)
  item_id: string | null;
  item_name: string;
  quantity: string;
  unit: ItemUnit;
  estimated_price: string;
  catalog_standard_price: number | null; // price ceiling — cannot exceed this (catalog items only)
  notes: string;
  isCustom: boolean;       // true = free-text item, not from catalog
  suggestCatalog: boolean; // true = POST to catalog as draft after PR submission
  // Reimbursement only: which real department the suggested catalog item
  // belongs to — "reimbursement" itself is a billing treatment, not a
  // catalog category, so this can't default to the MR's own department.
  suggestDepartment: ProcurementDepartment | "";
}

function generateLocalId() {
  return Math.random().toString(36).slice(2);
}

// One AMC contract line = one asset on its own payment schedule. Each line
// becomes its own service PO after approval.
interface AmcLine {
  id: string;
  assetId: string;
  billingCycle: ServicePoBillingCycle;
  cycleCountOverride: string;
  perCycleCost: string; // pre-GST, INR
  /** The whole contract value as typed; while set, the cost per cycle follows it divided by the number of cycles. */
  totalEntry?: string;
  /** Set when the line came from a proposal: its contract total before GST, a ceiling for the value. */
  proposalTotal?: number;
}

const newAmcLine = (over: Partial<AmcLine> = {}): AmcLine => ({
  id: generateLocalId(),
  assetId: "",
  billingCycle: "yearly",
  cycleCountOverride: "",
  perCycleCost: "",
  ...over,
});

const emptyItem = (): LineItem => ({
  id: generateLocalId(),
  item_id: null,
  item_name: "",
  quantity: "",
  unit: "piece",
  estimated_price: "",
  catalog_standard_price: null,
  notes: "",
  isCustom: false,
  suggestCatalog: false,
  suggestDepartment: "",
});

/** Rebuild the line-item editor rows from a saved MR. */
function hydrateItems(pr: PurchaseRequest): LineItem[] {
  const rows = (pr.purchase_request_items ?? []).map((it) => ({
    id: it.id,
    item_id: it.item_id ?? null,
    item_name: it.item_name,
    quantity: it.quantity != null ? String(it.quantity) : "",
    unit: it.unit,
    estimated_price: it.estimated_price != null ? String(it.estimated_price) : "",
    catalog_standard_price:
      it.procurement_items?.standard_price != null ? Number(it.procurement_items.standard_price) : null,
    notes: it.notes ?? "",
    // No catalog link means it was entered as a free-text custom item.
    isCustom: !it.item_id,
    suggestCatalog: false,
    suggestDepartment: "" as ProcurementDepartment | "",
  }));
  return rows.length > 0 ? rows : [emptyItem()];
}

export type MaterialRequestFormProps =
  | { mode: "create"; initialDepartment?: ProcurementDepartment | null; lockDepartment?: boolean; initialAssetId?: string | null; pr?: undefined }
  | { mode: "edit"; pr: PurchaseRequest; initialDepartment?: undefined; lockDepartment?: undefined; initialAssetId?: undefined };

export function MaterialRequestForm(props: MaterialRequestFormProps) {
  const isEdit = props.mode === "edit";
  const pr = props.pr;
  // Set when the request wizard chose the department — the type is then
  // changed by going back to the wizard, not by the dropdown.
  const departmentChosenByWizard = !!props.lockDepartment;

  const router = useRouter();
  const { user } = useCurrentUser();

  const [department, setDepartment] = useState<ProcurementDepartment>(() => {
    if (pr) return pr.department;
    const initial = props.initialDepartment ?? "pantry";
    return PROCUREMENT_DEPARTMENTS.includes(initial) ? initial : "pantry";
  });
  const [locationId, setLocationId] = useState<string>(pr?.location_id ?? "");
  const [companyId, setCompanyId] = useState<string>(pr?.company_id ?? "");
  const [companies, setCompanies] = useState<Company[]>([]);
  const isCenterScoped = (CENTER_SCOPED_DEPARTMENTS as readonly string[]).includes(department);

  // ── AMC fields (used when department === "amc") ─────────────────────────────
  // New AMC requests are asked one question at a time; editing keeps the single page.
  const [amcStep, setAmcStep] = useState(0);
  const [assets, setAssets] = useState<FacilityAsset[]>([]);
  const [serviceItemName, setServiceItemName] = useState(pr?.service_item_name ?? "");
  const [amcCoverageType, setAmcCoverageType] = useState<"comprehensive" | "labour_only">(
    pr?.amc_coverage_type ?? "comprehensive"
  );
  const [amcStartDate, setAmcStartDate] = useState(pr?.amc_start_date ?? "");
  const [amcEndDate, setAmcEndDate] = useState(pr?.amc_end_date ?? "");
  // AMC visits are stored as NULL to mean "unlimited".
  const [amcUnlimited, setAmcUnlimited] = useState(
    pr?.department === "amc" ? pr.amc_visits_covered == null : false
  );
  const [amcVisitsCovered, setAmcVisitsCovered] = useState(
    pr?.amc_visits_covered != null ? String(pr.amc_visits_covered) : ""
  );
  // AMC has no line-item editor — one AMC line per asset carries the commitment.
  // Each line is the single source of truth for how that asset's contract is paid:
  // unit = frequency, quantity = cycle count, estimated_price = per-cycle cost.
  // A contract that began before it was entered here: cycles already settled, visits already done.
  const [amcOpeningCycles, setAmcOpeningCycles] = useState<number>(pr?.opening_cycles ?? 0);
  const [amcOpeningVisits, setAmcOpeningVisits] = useState<number>(pr?.opening_visits ?? 0);
  const [amcLines, setAmcLines] = useState<AmcLine[]>(() => {
    if (pr?.department !== "amc") return [newAmcLine()];
    const prItems = pr.purchase_request_items ?? [];
    const rows = prItems.map((it) =>
      newAmcLine({
        // A request saved before per-asset lines has its asset on the request itself.
        assetId: it.linked_asset_id ?? (prItems.length === 1 ? pr.linked_asset_id ?? "" : ""),
        billingCycle: cycleFromUnit(it.unit),
        // A running contract stores only the cycles still to bill; the whole count is needed here.
        cycleCountOverride: it.quantity && (Number(it.quantity) > 1 || (pr.opening_cycles ?? 0) > 0)
          ? String(Number(it.quantity) + (pr.opening_cycles ?? 0))
          : "",
        perCycleCost: it.estimated_price ? String(it.estimated_price) : "",
      })
    );
    if (rows.length === 1 && !rows[0].perCycleCost && pr.total_estimated_amount) {
      rows[0].perCycleCost = String(pr.total_estimated_amount);
    }
    return rows.length ? rows : [newAmcLine()];
  });
  const [amcContactName, setAmcContactName] = useState(pr?.amc_contact_name ?? "");
  const [amcHelpline, setAmcHelpline] = useState(pr?.amc_helpline_number ?? "");
  const [amcContactEmail, setAmcContactEmail] = useState(pr?.amc_contact_email ?? "");
  const [amcEscalationName, setAmcEscalationName] = useState(pr?.amc_escalation_name ?? "");
  const [amcEscalationPhone, setAmcEscalationPhone] = useState(pr?.amc_escalation_phone ?? "");
  const [amcEscalation2Name, setAmcEscalation2Name] = useState(pr?.amc_escalation2_name ?? "");
  const [amcEscalation2Phone, setAmcEscalation2Phone] = useState(pr?.amc_escalation2_phone ?? "");
  // Advance request — admin will approve on the PO, but the ask starts here.
  const [advanceRequired, setAdvanceRequired] = useState(Number(pr?.advance_amount ?? 0) > 0);
  const [advanceExpanded, setAdvanceExpanded] = useState(Number(pr?.advance_amount ?? 0) > 0);
  const [advanceAmount, setAdvanceAmount] = useState(
    pr?.advance_amount != null ? String(pr.advance_amount) : ""
  );
  const [advanceMode, setAdvanceMode] = useState<"" | "neft" | "rtgs" | "imps" | "bank_transfer" | "cheque" | "cash">(
    pr?.advance_payment_mode ?? ""
  );
  const [advanceNotes, setAdvanceNotes] = useState(pr?.advance_notes ?? "");
  const [amcBudgetCheck, setAmcBudgetCheck] = useState<{
    has_budget: boolean;
    annual_budget: number | null;
    committed_so_far: number;
    provisional_in_pipeline: number;
    financial_year: number;
  } | null>(null);

  // ── Reimbursement fields (used when department === "reimbursement") ────────
  // Which customer this spend will be billed back to — required at submit.
  const [reimbursementContracts, setReimbursementContracts] = useState<
    { id: string; contract_number: string; lead?: { first_name: string; last_name: string; company?: string } }[]
  >([]);
  const [billableContractId, setBillableContractId] = useState(pr?.billable_contract_id ?? "");

  // expenditure_type is derived automatically from department:
  // department="amc" → expenditure_type="amc"; everything else → "operational"
  const expenditureType = department === "amc" ? "amc" : "operational";

  const handleDepartmentChange = (v: ProcurementDepartment) => {
    setDepartment(v);
  };

  // Fetch AMC annual budget preview whenever AMC department is selected
  useEffect(() => {
    if (department !== "amc" || !companyId) { setAmcBudgetCheck(null); return; }
    fetch(`/api/procurement/budget/check?department=amc&expenditure_type=amc&amount=0&company_id=${companyId}`)
      .then((r) => r.json())
      .then((j) => setAmcBudgetCheck(j))
      .catch(() => setAmcBudgetCheck(null));
  }, [department, companyId]);

  // Companies — for new MRs, default to the first (Workvilla) once loaded.
  useEffect(() => {
    fetch("/api/companies")
      .then((r) => r.json())
      .then((j) => {
        const all: Company[] = j.data || [];
        setCompanies(all);
        if (!isEdit && all.length > 0) {
          // Functional update: an asset shortcut may already have chosen the asset's company.
          setCompanyId((cur) => cur || all[0].id);
        }
      })
      .catch(() => setCompanies([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fetch facility assets for the AMC asset-picker (only when AMC is selected)
  useEffect(() => {
    if (department !== "amc" || assets.length > 0) return;
    // Assets in maintenance are the ones most likely to need an AMC, so they are listed too (labelled).
    Promise.all(
      ["active", "maintenance"].map((st) =>
        fetch(`/api/facility/assets?status=${st}`).then((r) => r.json()).then((j) => (j.data ?? []) as FacilityAsset[])
      )
    )
      .then(([active, maintenance]) => setAssets([...active, ...maintenance]))
      .catch(() => setAssets([]));
  }, [department, assets.length]);

  // Fetch active contracts for the reimbursement billable-contract picker
  useEffect(() => {
    if (department !== "reimbursement" || reimbursementContracts.length > 0) return;
    fetch("/api/contracts?status=active&limit=100")
      .then((r) => r.json())
      .then((j) => setReimbursementContracts(j.data ?? []))
      .catch(() => setReimbursementContracts([]));
  }, [department, reimbursementContracts.length]);

  // Auto-fill service name + end date when asset/start date change.
  // Other live AMCs already covering the chosen assets in these dates (advisory; never blocks saving).
  const amcOverlaps = useAmcOverlap(amcLines.map((l) => l.assetId), amcStartDate, amcEndDate, isEdit ? pr?.id : undefined);
  const updateAmcLine = (id: string, patch: Partial<AmcLine>) =>
    setAmcLines((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  // Arrived from an asset's page: pre-pick that asset (and its centre) once, even if it is not
  // in the Active-only list the picker loads.
  const assetPrefilled = useRef(false);
  const initialAssetId = props.initialAssetId;
  useEffect(() => {
    if (!initialAssetId || assetPrefilled.current || department !== "amc" || isEdit) return;
    assetPrefilled.current = true;
    fetch(`/api/facility/assets/${initialAssetId}`)
      .then((r) => r.json())
      .then((j) => {
        const a = j.data as FacilityAsset | undefined;
        if (!a?.id) return;
        setAssets((prev) => (prev.some((x) => x.id === a.id) ? prev : [...prev, a]));
        setAmcLines((prev) => (prev[0] && !prev[0].assetId ? prev.map((l, i) => (i === 0 ? { ...l, assetId: a.id } : l)) : prev));
        setServiceItemName((cur) => cur || `Annual Maintenance Contract — ${a.name}`);
        if (a.location_id) {
          setLocationId((cur) => cur || (a.location_id as string));
          // The centre only exists under its own company, so switch to that company too.
          fetch("/api/locations")
            .then((r) => r.json())
            .then((lj) => {
              const loc = (lj.data ?? []).find((l: { id: string; company_id?: string | null }) => l.id === a.location_id);
              if (loc?.company_id) setCompanyId(loc.company_id);
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
  }, [initialAssetId, department, isEdit]);
  const handleAssetSelect = (lineId: string, assetId: string) => {
    updateAmcLine(lineId, { assetId });
    if (assetId && !serviceItemName && amcLines[0]?.id === lineId) {
      const a = assets.find((x) => x.id === assetId);
      if (a) setServiceItemName(`Annual Maintenance Contract — ${a.name}`);
    }
  };
  const addAmcLine = () =>
    setAmcLines((prev) => {
      const last = prev[prev.length - 1];
      return [...prev, newAmcLine({ billingCycle: last.billingCycle, cycleCountOverride: last.cycleCountOverride, perCycleCost: last.perCycleCost })];
    });
  const removeAmcLine = (id: string) => setAmcLines((prev) => (prev.length > 1 ? prev.filter((l) => l.id !== id) : prev));
  const copyFirstAmcLineToAll = () =>
    setAmcLines((prev) => prev.map((l) => ({ ...l, billingCycle: prev[0].billingCycle, cycleCountOverride: prev[0].cycleCountOverride, perCycleCost: prev[0].perCycleCost })));
  const handleAmcStartDateChange = (v: string) => {
    setAmcStartDate(v);
    if (v && !amcEndDate) {
      const d = new Date(v);
      d.setFullYear(d.getFullYear() + 1);
      d.setDate(d.getDate() - 1);
      setAmcEndDate(d.toISOString().split("T")[0]);
    }
  };
  const [notes, setNotes] = useState(pr?.notes ?? "");
  const [account, setAccount] = useState(() => emptyRequestAccount(pr?.billing_account_id));
  const showAccount = department !== "amc" && department !== "reimbursement";
  const [tolerancePercent, setTolerancePercent] = useState<number>(pr?.tolerance_requested_percent ?? 0);
  const [toleranceReason, setToleranceReason] = useState(pr?.tolerance_reason ?? "");
  const [items, setItems] = useState<LineItem[]>(() => (pr ? hydrateItems(pr) : [emptyItem()]));
  // Quotations: staged in client memory until the MR is created, then uploaded.
  // Edit mode doesn't stage any — existing quotations are managed on the detail page.
  const [quotations, setQuotations] = useState<Array<{
    id: string;
    vendor_name: string;
    amount: string;
    notes: string;
    file: File | null;
  }>>([]);
  const [submitting, setSubmitting] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [showPriceWarning, setShowPriceWarning] = useState(false);
  const [missingPriceItems, setMissingPriceItems] = useState<string[]>([]);
  // Pre-GST confirm gate — appears on submit when any item has a price entered.
  // Acks (per session) that the user has read it; after first confirm, suppress for repeat submits.
  const [showPreGstConfirm, setShowPreGstConfirm] = useState(false);
  const [preGstAcked, setPreGstAcked] = useState(false);
  // Soft gate — appears on submit when no quotation is attached (e.g. repeat / pre-approved orders).
  // Submitting without one is allowed; the approver just sees an advisory warning, not a block.
  const [showQuotationWarning, setShowQuotationWarning] = useState(false);
  const userRole = user?.role ?? "";
  const canSeePrices = ["admin", "manager"].includes(userRole);

  // Moving an MR into or out of Reimbursement redirects spend into or out of a
  // customer-billed bucket, so it stays admin-only even though every other field
  // is freely editable before approval.
  const canCrossReimbursementBoundary = userRole === "admin";
  const reimbursementLocked =
    isEdit && !canCrossReimbursementBoundary && pr!.department === "reimbursement";

  // Catalog picker
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogItems, setCatalogItems] = useState<ProcurementItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [targetItemId, setTargetItemId] = useState<string | null>(null); // which line item we're picking for

  // Locations
  const [locations, setLocations] = useState<Location[]>([]);

  useEffect(() => {
    if (!companyId) { setLocations([]); return; }
    fetch(`/api/locations?company_id=${companyId}`).then((r) => r.json()).then((j) => setLocations(j.data || []));
  }, [companyId]);

  // Changing the company invalidates the previously selected location — the
  // two companies have entirely separate location lists (create mode only;
  // an existing MR's company is locked, see the selector below).
  const handleCompanyChange = (v: string) => {
    setCompanyId(v);
    if (!isEdit) setLocationId("");
  };

  // Fetch catalog items when department changes or catalog opens
  useEffect(() => {
    if (!catalogOpen) return;
    setCatalogLoading(true);
    const params = new URLSearchParams({ department });
    if (catalogSearch.trim()) params.set("search", catalogSearch.trim());
    fetch(`/api/procurement/items?${params}`)
      .then((r) => r.json())
      .then((j) => setCatalogItems(j.data || []))
      .finally(() => setCatalogLoading(false));
  }, [catalogOpen, department, catalogSearch]);

  const openCatalogForItem = (localId: string) => {
    setTargetItemId(localId);
    setCatalogSearch("");
    setCatalogOpen(true);
  };

  const selectCatalogItem = (catalogItem: ProcurementItem) => {
    const stdPrice = catalogItem.standard_price != null ? Number(catalogItem.standard_price) : null;
    setItems((prev) =>
      prev.map((li) =>
        li.id === targetItemId
          ? {
              ...li,
              item_id: catalogItem.id,
              item_name: catalogItem.name,
              unit: catalogItem.unit,
              catalog_standard_price: stdPrice,
              isCustom: false,
              suggestCatalog: false,
              // Pre-fill price only if current entry is blank or higher than catalog ceiling
              estimated_price: stdPrice != null
                ? String(stdPrice)
                : li.estimated_price,
            }
          : li
      )
    );
    setCatalogOpen(false);
  };

  const updateItem = (localId: string, field: keyof LineItem, value: string | boolean) => {
    setItems((prev) =>
      prev.map((li) => (li.id === localId ? { ...li, [field]: value } : li))
    );
  };

  const removeItem = (localId: string) => {
    if (items.length <= 1) {
      toast.error("At least one item is required");
      return;
    }
    setItems((prev) => prev.filter((li) => li.id !== localId));
  };

  const totalEstimated = items.reduce((sum, li) => {
    const q = parseFloat(li.quantity);
    const p = parseFloat(li.estimated_price);
    if (!isNaN(q) && !isNaN(p)) return sum + q * p;
    return sum;
  }, 0);

  // ── AMC cycle maths ────────────────────────────────────────────────────────
  // total_estimated_amount must always be the FULL contract commitment, because
  // the AMC budget banner sums it. Storing a per-month figure there would make a
  // monthly contract consume a twelfth of the budget it actually commits.
  const amcWizard = department === "amc" && !isEdit;
  const todayIso = (() => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`; })();
  const amcRunning = department === "amc" && startedBefore(amcStartDate, todayIso);
  // Before an opening position is applied: the whole contract's cycle count for a line.
  const amcLineFull = (l: AmcLine) => {
    const derived = cyclesBetween(amcStartDate, amcEndDate, l.billingCycle);
    const override = l.cycleCountOverride.trim() !== "" && parseInt(l.cycleCountOverride) > 0 ? parseInt(l.cycleCountOverride) : null;
    return { derived, count: override ?? derived ?? 1 };
  };
  const runningSchedule = amcRunning && amcLines[0]
    ? cycleSchedule(amcStartDate, amcEndDate, amcLines[0].billingCycle, amcLineFull(amcLines[0]).count)
    : [];
  const runningProblem = amcRunning ? runningScheduleProblem(amcLines.map((l) => ({ billingCycle: l.billingCycle, count: amcLineFull(l).count }))) : null;
  const maxSettled = maxSettledCycles(runningSchedule, todayIso);
  // Settled cycles only count while the contract is running and its schedule is shared; an edit of a
  // saved running contract (no step to change it) keeps what was stored.
  const openingCycles = department !== "amc" || runningProblem ? 0
    : amcWizard ? (amcRunning ? Math.min(amcOpeningCycles, maxSettled) : 0)
    : amcOpeningCycles;
  const openingVisits = amcWizard && !amcRunning ? 0 : amcOpeningVisits;
  const amcLineCalc = (l: AmcLine) => {
    const { derived, count: fullCount } = amcLineFull(l);
    const cost = parseFloat(l.perCycleCost) || 0;
    const fig = runningFigures(cost, fullCount, openingCycles);
    // `count` is what is still to bill here; it is what the request line stores.
    const count = fullCount - Math.min(openingCycles, Math.max(0, fullCount - 1));
    return { derived, count, fullCount, cost, total: fig.remaining, fullTotal: fig.full, paidTotal: fig.paid };
  };
  // A typed contract total is split over the agreed number of payments; it follows later changes to the dates or frequency.
  const totalKey = amcLines.map((l) => `${l.totalEntry ?? ""}|${amcLineFull(l).count}`).join(",");
  useEffect(() => {
    setAmcLines((prev) => {
      let changed = false;
      const next = prev.map((l) => {
        const total = parseFloat(l.totalEntry ?? "");
        if (!(total > 0)) return l;
        const want = String(Math.round((total / amcLineFull(l).count) * 100) / 100);
        if (want === l.perCycleCost) return l;
        changed = true;
        return { ...l, perCycleCost: want };
      });
      return changed ? next : prev;
    });
    // amcLineFull reads the dates, which totalKey already reflects through each line's cycle count.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totalKey]);
  // Filled from a proposal: everything stays editable, but the value can only go down from the proposal's.
  const hasProposal = department === "amc" && amcLines.some((l) => l.proposalTotal != null);
  const proposalCapError = (): string | null => {
    for (let i = 0; i < amcLines.length; i++) {
      const l = amcLines[i];
      if (l.proposalTotal == null) continue;
      if (amcLineCalc(l).fullTotal > l.proposalTotal + PROPOSAL_CAP_TOLERANCE) {
        return `${amcLines.length > 1 ? `Line ${i + 1}: ` : ""}${proposalCapMessage(l.proposalTotal)}`;
      }
    }
    return null;
  };
  const amcContractTotal = amcLines.reduce((sum, l) => sum + amcLineCalc(l).total, 0);
  const amcFullTotal = amcLines.reduce((sum, l) => sum + amcLineCalc(l).fullTotal, 0);
  const amcPaidTotal = amcLines.reduce((sum, l) => sum + amcLineCalc(l).paidTotal, 0);

  const buildPayload = (submit?: boolean) => {
    // For AMC, synthesize a single line item from the AMC service block so the
    // items table stays consistent (every PR has ≥1 item).
    const isAmc = department === "amc";
    const amcBaseName = serviceItemName.trim() || "Annual Maintenance Contract";
    const payloadItems = isAmc
      ? amcLines.map((l) => {
          const c = amcLineCalc(l);
          const asset = assets.find((a) => a.id === l.assetId);
          return {
            item_id: null,
            // With several lines, the asset name tells the PO step which line is which.
            item_name: amcLines.length > 1 && asset ? `${amcBaseName} — ${asset.name}` : amcBaseName,
            quantity: c.count,
            unit: CYCLE_ITEM_UNIT[l.billingCycle] as ItemUnit,
            estimated_price: c.cost || null,
            notes: undefined,
            linked_asset_id: l.assetId || null,
            proposal_line_total: l.proposalTotal ?? null,
          };
        })
      : items.map((li) => ({
          item_id: li.item_id || null,
          item_name: li.item_name.trim(),
          quantity: parseFloat(li.quantity),
          unit: li.unit,
          estimated_price: li.estimated_price ? parseFloat(li.estimated_price) : null,
          notes: li.notes.trim() || undefined,
        }));

    return {
      department,
      company_id: companyId,
      location_id: locationId || null,
      expenditure_type: expenditureType,
      notes: notes.trim() || undefined,
      ...(showAccount ? requestAccountPayload(account) : {}),
      // AMC contracts bill fixed cycle amounts, so tolerance is never offered for them.
      tolerance_requested_percent: isAmc ? 0 : tolerancePercent,
      tolerance_reason: !isAmc && tolerancePercent > 0 ? toleranceReason.trim() || null : null,
      ...(submit !== undefined && { submit }),
      items: payloadItems,
      // AMC-specific fields — only sent when relevant, but always included
      // (server ignores them on non-AMC departments).
      ...(isAmc && {
        service_item_name: serviceItemName.trim() || null,
        // Kept on the request only while it has a single line, so older readers still work.
        linked_asset_id: amcLines.length === 1 ? amcLines[0].assetId || null : null,
        amc_coverage_type: amcCoverageType,
        amc_start_date: amcStartDate || null,
        amc_end_date: amcEndDate || null,
        amc_visits_covered: amcUnlimited ? null : (parseInt(amcVisitsCovered) || null),
        opening_cycles: openingCycles,
        opening_visits: openingVisits,
        amc_contact_name: amcContactName.trim() || null,
        amc_helpline_number: amcHelpline.trim() || null,
        amc_contact_email: amcContactEmail.trim() || null,
        amc_escalation_name: amcEscalationName.trim() || null,
        amc_escalation_phone: amcEscalationPhone.trim() || null,
        amc_escalation2_name: amcEscalation2Name.trim() || null,
        amc_escalation2_phone: amcEscalation2Phone.trim() || null,
        ...(advanceRequired && {
          advance_amount: parseFloat(advanceAmount) || null,
          advance_payment_mode: advanceMode || null,
          advance_notes: advanceNotes.trim() || null,
        }),
      }),
      // Reimbursement-specific field — which customer this will be billed to.
      ...(department === "reimbursement" && {
        billable_contract_id: billableContractId || null,
      }),
    };
  };

  const isPriceOverCeiling = (li: LineItem): boolean => {
    if (li.isCustom) return false; // no ceiling for custom items
    if (li.catalog_standard_price == null || !li.estimated_price) return false;
    return parseFloat(li.estimated_price) > li.catalog_standard_price;
  };

  const validQuotations = quotations.filter(
    (q) => q.file && q.vendor_name.trim() && q.amount && !isNaN(parseFloat(q.amount))
  );

  const addQuotation = () => {
    setQuotations((prev) => [
      ...prev,
      { id: generateLocalId(), vendor_name: "", amount: "", notes: "", file: null },
    ]);
  };

  const updateQuotation = (
    localId: string,
    field: "vendor_name" | "amount" | "notes",
    value: string,
  ) => {
    setQuotations((prev) =>
      prev.map((q) => (q.id === localId ? { ...q, [field]: value } : q))
    );
  };

  const setQuotationFile = (localId: string, file: File | null) => {
    if (file && file.size > 50 * 1024 * 1024) {
      toast.error("File too large (max 50 MB)");
      return;
    }
    setQuotations((prev) =>
      prev.map((q) => (q.id === localId ? { ...q, file } : q))
    );
  };

  const removeQuotation = (localId: string) => {
    setQuotations((prev) => prev.filter((q) => q.id !== localId));
  };

  // Upload each staged quotation against the freshly-created MR.
  // Returns the number that succeeded.
  const uploadQuotationsFor = async (prId: string): Promise<number> => {
    let ok = 0;
    for (const q of validQuotations) {
      if (!q.file) continue;
      // Storage first, then the details: the route no longer accepts the file itself.
      const result = await uploadQuotation(prId, { file: q.file, vendor_name: q.vendor_name, amount: q.amount, notes: q.notes });
      if (result.ok) ok++;
      else toast.error(`Failed to upload quotation from ${q.vendor_name}: ${result.error}`);
    }
    return ok;
  };

  const validate = (): string | null => {
    const accountProblem = showAccount ? requestAccountProblem(account) : null;
    if (accountProblem) return accountProblem;
    if (!companyId) return "Select which company this request is for";
    if (isEdit && department !== pr!.department && !canCrossReimbursementBoundary) {
      if (department === "reimbursement" || pr!.department === "reimbursement") {
        return "Only an admin can move a material request into or out of Reimbursement";
      }
    }
    if (department === "amc") {
      const lineAssets = amcLines.map((l) => l.assetId);
      if (!serviceItemName.trim()) return "Please enter the service / contract name";
      if (!amcStartDate || !amcEndDate) return "AMC start and end dates are required";
      if (new Date(amcEndDate) <= new Date(amcStartDate)) return "AMC end date must be after the start date";
      if (!amcUnlimited && (!amcVisitsCovered || parseInt(amcVisitsCovered) <= 0))
        return "Enter the number of visits covered, or tick 'Unlimited visits'";
      for (let i = 0; i < amcLines.length; i++) {
        const l = amcLines[i];
        const at = amcLines.length > 1 ? ` on line ${i + 1}` : "";
        if (!l.assetId) return `Please select the asset this AMC covers${at}`;
        const amt = parseFloat(l.perCycleCost);
        if (!amt || amt <= 0) return `Enter the ${CYCLE_COST_LABEL[l.billingCycle].toLowerCase()} (pre-GST)${at}`;
        const capErr = proposalCapError();
        if (capErr) return capErr;
        if (l.cycleCountOverride.trim() !== "" && parseInt(l.cycleCountOverride) <= 0)
          return `Number of cycles must be at least 1${at}`;
      }
      if (new Set(lineAssets).size !== lineAssets.length) return "Each asset can only appear on one line";
      if (!amcContactName.trim() || !amcHelpline.trim()) return "Primary contact name and helpline number are required";
      if (advanceRequired) {
        const adv = parseFloat(advanceAmount);
        if (!adv || adv <= 0) return "Advance amount must be greater than zero";
        // Advance is against the whole contract, not a single cycle.
        if (adv > amcContractTotal) return "Advance amount cannot exceed the total AMC commitment";
        if (!advanceMode) return "Select an advance payment mode";
      }
      return null;
    }
    if (department === "reimbursement" && !billableContractId) {
      return "Select which customer's contract this reimbursement work will be billed to";
    }
    if (tolerancePercent > 0 && !toleranceReason.trim()) {
      return "Say why the final invoice may differ from the estimate";
    }
    if ((CENTER_SCOPED_DEPARTMENTS as readonly string[]).includes(department) && !locationId) {
      return "Select which center this request is for";
    }
    for (const li of items) {
      if (!li.isCustom && !li.item_id) return "Please select all catalog items from the catalog, or use the Custom Item option for unlisted items";
      if (li.isCustom && !li.item_name.trim()) return "Custom items must have a name";
      if (!li.item_name.trim()) return "All items must have a name";
      if (!li.quantity || isNaN(parseFloat(li.quantity)) || parseFloat(li.quantity) <= 0)
        return "All items must have a valid quantity";
      if (isPriceOverCeiling(li))
        return `Price for "${li.item_name}" cannot exceed the catalog price of ${formatCurrency(li.catalog_standard_price!)}`;
      if (department === "reimbursement" && li.suggestCatalog && !li.suggestDepartment)
        return `Select which department "${li.item_name}" actually belongs to before suggesting it for the catalog`;
    }
    return null;
  };

  // Submit catalog suggestions fire-and-forget after PR is created
  const submitCatalogSuggestions = (submittedItems: LineItem[]) => {
    const suggestions = submittedItems.filter((li) => li.isCustom && li.suggestCatalog && li.item_name.trim());
    if (suggestions.length === 0) return;
    Promise.allSettled(
      suggestions.map((li) =>
        fetch("/api/procurement/items", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: li.item_name.trim(),
            department: department === "reimbursement" ? li.suggestDepartment : department,
            unit: li.unit,
            standard_price: li.estimated_price ? parseFloat(li.estimated_price) : undefined,
            is_active: false,
            is_suggested: true,
          }),
        })
      )
    ).then(() => {
      toast.info(`${suggestions.length} item${suggestions.length > 1 ? "s" : ""} suggested for the catalog — admin will review`);
    });
  };

  const handleSaveDraft = async () => {
    const err = validate();
    if (err) { toast.error(err); return; }
    setSavingDraft(true);
    try {
      // Always create as draft first so we can attach quotations against the new id.
      const res = await fetch("/api/procurement/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildPayload(false)),
      });
      const json = await res.json();
      if (!res.ok) { toast.error(json.error || "Failed to save draft"); return; }
      if (validQuotations.length > 0) {
        await uploadQuotationsFor(json.data.id);
      }
      toast.success(`Draft saved — ${json.data.pr_number}`);
      submitCatalogSuggestions(items);
      router.push(`/procurement/requests/${json.data.id}`);
    } finally {
      setSavingDraft(false);
    }
  };

  const doSubmit = async () => {
    setSubmitting(true);
    try {
      // 1. Create the MR as draft so we have an id to attach quotations to.
      const res = await fetch("/api/procurement/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildPayload(false)),
      });
      const json = await res.json();
      if (!res.ok) { toast.error(json.error || "Failed to create request"); return; }
      const prId: string = json.data.id;

      // 2. Upload quotations, if any were staged. No quotations attached at all is a
      // valid path now (repeat / pre-approved orders) — only a genuine upload failure
      // (staged quotations that all failed to upload) should block submission here.
      if (validQuotations.length > 0) {
        const uploaded = await uploadQuotationsFor(prId);
        if (uploaded < 1) {
          toast.error(
            "Could not upload any quotations — MR saved as draft. Open it and upload supporting files before submitting."
          );
          submitCatalogSuggestions(items);
          router.push(`/procurement/requests/${prId}`);
          return;
        }
      }

      // 3. Now flip status → submitted.
      const submitRes = await fetch(`/api/procurement/requests/${prId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "submit" }),
      });
      const submitJson = await submitRes.json();
      if (!submitRes.ok) {
        toast.error(
          `Quotations attached but submission failed: ${submitJson.error ?? submitRes.statusText}. Open the MR and submit manually.`
        );
        submitCatalogSuggestions(items);
        router.push(`/procurement/requests/${prId}`);
        return;
      }

      toast.success(`Request submitted — ${json.data.pr_number}`);
      submitCatalogSuggestions(items);
      router.push(`/procurement/requests/${prId}`);
    } finally {
      setSubmitting(false);
    }
  };

  /** Edit mode: save every field in place. Status is deliberately left untouched. */
  const doSave = async () => {
    setSubmitting(true);
    try {
      const res = await fetch(`/api/procurement/requests/${pr!.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildPayload()),
      });
      const json = await res.json();
      if (!res.ok) { toast.error(json.error || "Failed to save changes"); return; }
      toast.success(`${pr!.pr_number} updated`);
      submitCatalogSuggestions(items);
      router.push(`/procurement/requests/${pr!.id}`);
      router.refresh();
    } finally {
      setSubmitting(false);
    }
  };

  // Runs the remaining submit gates (AMC bypass, missing-price, pre-GST) once the
  // quotation check has passed or been explicitly acknowledged.
  const continueSubmitAfterQuotationCheck = () => {
    // AMC skips the goods-specific missing-price + pre-GST gates — annual amount
    // is captured directly in the AMC block and validate() already required it.
    if (department === "amc") {
      doSubmit();
      return;
    }
    // Warn if any item is missing an estimated price — the omission cascades
    // silently through approval → PO → vendor bill with no price on record.
    const noPriceItems = items
      .filter((li) => !li.estimated_price || parseFloat(li.estimated_price) <= 0)
      .map((li) => li.item_name || "Unnamed item");
    if (noPriceItems.length > 0) {
      setMissingPriceItems(noPriceItems);
      setShowPriceWarning(true);
      return;
    }
    // Pre-GST gate: if any item has a price entered, confirm it's pre-GST. Common mistake.
    const hasPricedItems = items.some((li) => li.estimated_price && parseFloat(li.estimated_price) > 0);
    if (hasPricedItems && !preGstAcked) {
      setShowPreGstConfirm(true);
      return;
    }
    doSubmit();
  };

  const handleSubmit = () => {
    const err = validate();
    if (err) { toast.error(err); return; }
    // Soft gate: warn (don't block) when no quotation is attached — repeat / pre-approved
    // orders can still be submitted; approval will just show the approver an advisory warning.
    if (validQuotations.length < 1) {
      setShowQuotationWarning(true);
      return;
    }
    continueSubmitAfterQuotationCheck();
  };

  const handleSave = () => {
    const err = validate();
    if (err) { toast.error(err); return; }
    // Same pre-GST trap applies to edits — a corrected price is just as likely to
    // be typed GST-inclusive as the original was.
    const hasPricedItems =
      department === "amc"
        ? amcLines.some((l) => parseFloat(l.perCycleCost) > 0)
        : items.some((li) => li.estimated_price && parseFloat(li.estimated_price) > 0);
    if (hasPricedItems && !preGstAcked) {
      setShowPreGstConfirm(true);
      return;
    }
    doSave();
  };

  /** What the pre-GST confirm dialog proceeds to, depending on mode. */
  const proceedAfterPreGst = () => {
    setPreGstAcked(true);
    setShowPreGstConfirm(false);
    setTimeout(() => { void (isEdit ? doSave() : doSubmit()); }, 0);
  };

  const amcSteps = amcStepsFor(amcRunning);
  const lastAmcStep = amcSteps.length - 1;
  const stepKey = amcSteps[Math.min(amcStep, lastAmcStep)].key;
  /** Hides a block on every step but its own; unchanged when not in the step-by-step flow. */
  const showStep = (key: string) => (!amcWizard || stepKey === key ? "" : "hidden");
  const goToAmcStep = (n: number) => { setAmcStep(n); window.scrollTo({ top: 0, behavior: "smooth" }); };
  // A proposal that is being read, or read but not yet used or dismissed, holds the wizard on its first step.
  const [proposalPending, setProposalPending] = useState(false);
  const waitingOnProposal = proposalPending && stepKey === "proposal";
  const nextAmcStep = () => {
    if (waitingOnProposal) return;
    const capErr = proposalCapError();
    if (capErr) { toast.error(capErr); return; }
    const err = validateAmcStep(amcStep, {
      companyId, serviceName: serviceItemName, startDate: amcStartDate, endDate: amcEndDate,
      unlimitedVisits: amcUnlimited, visitsCovered: amcVisitsCovered,
      lines: amcLines.map((l) => ({ assetId: l.assetId, perCycleCost: l.perCycleCost, cycleCountOverride: l.cycleCountOverride })),
      contactName: amcContactName, helpline: amcHelpline,
      running: { scheduleProblem: runningProblem },
    }, amcSteps);
    if (err) { toast.error(err); return; }
    goToAmcStep(amcStep + 1);
  };

  // Dropping an applied proposal lifts its lock (asset, dates, schedule, value ceiling) and its attached file, so a wrong
  // match or the wrong proposal is never a dead end. The values it filled stay, now editable.
  const proposalQuoteId = useRef<string | null>(null);
  const discardProposal = () => {
    setAmcLines((prev) => prev.map((l) => ({ ...l, proposalTotal: undefined })));
    const qid = proposalQuoteId.current;
    if (qid) setQuotations((prev) => prev.filter((q) => q.id !== qid));
    proposalQuoteId.current = null;
  };

  /** Fills the wizard from a proposal the user confirmed; returns how many details were set. */
  const applyProposalPrefill = (plan: PrefillPlan, file: File, x: ExtractedAmcProposal, answers: PrefillAnswers): number => {
    const u = plan.updates;
    let count = 0;
    if (u.serviceName !== undefined) { setServiceItemName(u.serviceName); count++; }
    if (u.startDate !== undefined && u.endDate !== undefined) { setAmcStartDate(u.startDate); setAmcEndDate(u.endDate); count += 2; }
    if (u.visitsCovered !== undefined) { setAmcVisitsCovered(u.visitsCovered); setAmcUnlimited(false); count++; }
    if (u.coverage !== undefined) { setAmcCoverageType(u.coverage); count++; }
    if (u.contactName !== undefined) { setAmcContactName(u.contactName); count++; }
    if (u.helpline !== undefined) { setAmcHelpline(u.helpline); count++; }
    if (u.contactEmail !== undefined) { setAmcContactEmail(u.contactEmail); count++; }
    if (u.firstLine) {
      const fl = u.firstLine;
      setAmcLines((prev) => prev.map((l, i) => (i === 0 ? { ...l, billingCycle: fl.billingCycle, perCycleCost: fl.perCycleCost ?? l.perCycleCost, cycleCountOverride: "", proposalTotal: fl.proposalTotal } : l)));
      count += fl.perCycleCost === undefined ? 1 : 2;
    }
    if (u.lines) {
      setAmcLines(u.lines.map((l) => newAmcLine({ assetId: l.assetId, billingCycle: l.billingCycle, perCycleCost: l.perCycleCost, proposalTotal: l.proposalTotal })));
      count += u.lines.length;
    }
    // Keep the proposal itself as the attached quotation, so the approver can read it.
    // When some units were left out, the attached figure is what this request covers, so the approver
    // never sees a quotation that disagrees with the lines; the full proposal total stays in the note.
    const scope = plan.unitScope && plan.unitScope.leftOut > 0 ? plan.unitScope : null;
    const amount = scope ? scope.coveredTotal : answers.amount !== undefined ? Number(answers.amount) : x.valueBeforeGst;
    const quoteNotes = scope
      ? `AMC proposal. Covers ${scope.covered} of the ${scope.covered + scope.leftOut} units listed (${formatCurrency(scope.coveredTotal)} before GST${scope.proposalTotal ? ` of ${formatCurrency(scope.proposalTotal)}` : ""}); ${scope.leftOut} left out.`
      : "AMC proposal";
    const quoteId = generateLocalId();
    proposalQuoteId.current = quoteId;
    setQuotations((prev) => [
      ...prev,
      { id: quoteId, vendor_name: x.vendorName ?? "Vendor", amount: amount ? String(amount) : "", notes: quoteNotes, file },
    ]);
    toast.success("Filled in from the proposal. Check each step as you go.");
    return count;
  };

  return (
    <div className="space-y-6 max-w-4xl mx-auto">
      <PageBreadcrumb
        current={{ label: isEdit ? `Edit ${pr!.pr_number}` : "New Material Request" }}
        fallbackParent={{ href: "/procurement/requests", label: "Material Requests" }}
      />
      {/* Header */}
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={() => router.back()}>
          <ChevronLeft className="h-5 w-5" />
        </Button>
        <div>
          <h1 className="text-2xl font-bold">
            {isEdit ? `Edit ${pr!.pr_number}` : "New Material Request"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {isEdit
              ? "Correct any detail on this request. It stays in its current status — no re-approval is triggered."
              : amcWizard
                ? "Set up a new AMC contract, one question at a time"
                : "Fill in details and add items to request"}
          </p>
        </div>
      </div>

      {amcWizard && <AmcStepHeader step={amcStep} steps={amcSteps} />}

      {/* Request Details */}
      <Card className={showStep("who")}>
        <CardHeader>
          <CardTitle className="text-base">Request Details</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="company">Company <span className="text-red-500">*</span></Label>
            <Select value={companyId} onValueChange={handleCompanyChange} disabled={isEdit}>
              <SelectTrigger id="company">
                <SelectValue placeholder="Select company" />
              </SelectTrigger>
              <SelectContent>
                {companies.map((c) => (
                  <SelectItem key={c.id} value={c.id}>{c.brand_name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {isEdit && (
              <p className="text-xs text-muted-foreground flex items-start gap-1">
                <Lock className="h-3 w-3 mt-0.5 flex-shrink-0" />
                Company can&apos;t be changed after a request is created
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="department">Department <span className="text-red-500">*</span></Label>
            <Select
              value={department}
              onValueChange={(v) => handleDepartmentChange(v as ProcurementDepartment)}
              disabled={reimbursementLocked || departmentChosenByWizard}
            >
              <SelectTrigger id="department">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PROCUREMENT_DEPARTMENTS.map((d) => (
                  <SelectItem
                    key={d}
                    value={d}
                    disabled={isEdit && d === "reimbursement" && !canCrossReimbursementBoundary}
                  >
                    <div className="flex flex-col">
                      <span>{PROCUREMENT_DEPARTMENT_LABELS[d]}</span>
                      <span className="text-xs text-muted-foreground">{PROCUREMENT_DEPARTMENT_EXAMPLES[d]}</span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {departmentChosenByWizard ? (
              <p className="text-xs text-muted-foreground flex items-start gap-1">
                <Lock className="h-3 w-3 mt-0.5 flex-shrink-0" />
                <span>
                  Set by what you chose to buy.{" "}
                  <Link href="/procurement/requests/new" className="underline">Change type</Link>
                </span>
              </p>
            ) : isEdit && !canCrossReimbursementBoundary ? (
              <p className="text-xs text-muted-foreground flex items-start gap-1">
                <Lock className="h-3 w-3 mt-0.5 flex-shrink-0" />
                {reimbursementLocked
                  ? "This MR is billed back to a customer — only an admin can move it out of Reimbursement."
                  : "Only an admin can move an MR into Reimbursement (customer-billed spend)."}
              </p>
            ) : (
              department && (
                <p className="text-xs text-muted-foreground">
                  e.g. {PROCUREMENT_DEPARTMENT_EXAMPLES[department]}
                </p>
              )
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="location">
              {isCenterScoped ? "Center" : "Location"}
              {isCenterScoped && <span className="text-red-500 ml-0.5">*</span>}
            </Label>
            <Select value={locationId || "__none__"} onValueChange={(v) => setLocationId(v === "__none__" ? "" : v)}>
              <SelectTrigger id="location">
                <SelectValue placeholder={isCenterScoped ? "Select which center this is for" : "Select location (optional)"} />
              </SelectTrigger>
              <SelectContent>
                {!isCenterScoped && <SelectItem value="__none__">No specific location</SelectItem>}
                {locations.map((loc) => (
                  <SelectItem key={loc.id} value={loc.id}>{loc.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {isCenterScoped && (
              <p className="text-xs text-muted-foreground">
                Who this spend belongs to — even if it&apos;s picked up from NUN 5th floor and transferred over.
              </p>
            )}
          </div>

          {/* AMC annual budget preview — shown when AMC department is selected */}
          {department === "amc" && amcBudgetCheck && (
            <div className="sm:col-span-2 rounded-lg border bg-purple-50 border-purple-200 px-3 py-2.5 space-y-1">
              {amcBudgetCheck.has_budget ? (
                <>
                  <p className="text-xs font-semibold text-purple-800">
                    AMC Annual Budget · FY {amcBudgetCheck.financial_year}-{String(amcBudgetCheck.financial_year + 1).slice(-2)}
                  </p>
                  <div className="flex flex-wrap gap-3 text-xs text-purple-700">
                    <span>Budget: <span className="font-semibold">{formatCurrency(amcBudgetCheck.annual_budget ?? 0)}</span></span>
                    <span>Committed: <span className="font-semibold">{formatCurrency(amcBudgetCheck.committed_so_far)}</span></span>
                    {amcBudgetCheck.provisional_in_pipeline > 0 && (
                      <span className="text-amber-700">In pipeline: <span className="font-semibold">{formatCurrency(amcBudgetCheck.provisional_in_pipeline)}</span></span>
                    )}
                    <span>Remaining: <span className="font-semibold">
                      {formatCurrency(Math.max(0, (amcBudgetCheck.annual_budget ?? 0) - amcBudgetCheck.committed_so_far))}
                    </span></span>
                  </div>
                </>
              ) : (
                <p className="text-xs text-purple-700">No AMC annual budget configured for this financial year. This request will be marked as provisional.</p>
              )}
            </div>
          )}

          {/* Reimbursement: which customer this spend will be billed back to */}
          {department === "reimbursement" && (
            <div className="sm:col-span-2 space-y-1.5">
              <Label htmlFor="billable-contract">Bill to Customer (Contract) <span className="text-red-500">*</span></Label>
              <Select
                value={billableContractId}
                onValueChange={setBillableContractId}
                disabled={reimbursementLocked}
              >
                <SelectTrigger id="billable-contract">
                  <SelectValue placeholder={reimbursementContracts.length === 0 ? "Loading contracts…" : "Select a contract"} />
                </SelectTrigger>
                <SelectContent>
                  {reimbursementContracts.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.contract_number}
                      {c.lead ? ` — ${c.lead.company || `${c.lead.first_name} ${c.lead.last_name}`}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                This spend is outside department budgets and will be recovered from this customer once approved — via a manually marked-up invoice, from the Material Request page.
              </p>
            </div>
          )}

          {showAccount && (
            <div className="space-y-3 sm:col-span-2">
              <RecurringBillCard context="request" />
              <RequestAccountField value={account} onChange={setAccount} canAdd={["admin", "manager", "office_admin"].includes(userRole)} />
            </div>
          )}

          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="notes">Notes <span className="text-xs text-muted-foreground font-normal">(will carry forward to Purchase Order)</span></Label>
            <Textarea
              id="notes"
              placeholder="Any additional context — this will be visible on the Purchase Order as well..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
            />
          </div>
          {department !== "amc" && (
            <div className="space-y-1.5 sm:col-span-2 rounded-md border bg-muted/30 p-3">
              <PriceToleranceField
                label="Could the final bill differ from this estimate?"
                percent={tolerancePercent}
                onPercentChange={setTolerancePercent}
                reason={toleranceReason}
                onReasonChange={setToleranceReason}
                estimate={totalEstimated}
              />
              <p className="text-xs text-muted-foreground">The approver can accept or change this.</p>
            </div>
          )}
        </CardContent>
      </Card>

      {amcWizard && stepKey === "who" && (
        <AmcProposalCard
          assets={assets}
          defaultLocationId={locationId || undefined}
          onAssetCreated={(a) => setAssets((prev) => (prev.some((x) => x.id === a.id) ? prev : [...prev, a]))}
          onApply={applyProposalPrefill}
          onPendingChange={setProposalPending}
          onDiscard={discardProposal}
          current={{
            serviceName: serviceItemName, startDate: amcStartDate, endDate: amcEndDate,
            visitsCovered: amcVisitsCovered, unlimitedVisits: amcUnlimited,
            contactName: amcContactName, helpline: amcHelpline, contactEmail: amcContactEmail,
            firstLine: { assetId: amcLines[0]?.assetId ?? "", perCycleCost: amcLines[0]?.perCycleCost ?? "", lineCount: amcLines.length },
          }}
        />
      )}

      {amcWizard && amcRunning && (stepKey === "who" || stepKey === "contract" || stepKey === "billing") && (
        <AmcRunningNotice startDate={amcStartDate} />
      )}

      {/* AMC Service Details — replaces the Line Items card when department=amc */}
      {department === "amc" && (
        <Card className={amcWizard && !["contract", "billing", "contacts"].includes(stepKey) ? "hidden" : ""}>
          <CardHeader className={`pb-3 ${amcWizard ? "hidden" : ""}`}>
            <CardTitle className="text-base flex items-center gap-2">
              <Wrench className="h-4 w-4" />
              AMC Service Details <span className="text-red-500">*</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className={`grid grid-cols-1 sm:grid-cols-2 gap-4 ${showStep("contract")}`}>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="service-item-name">Service / Contract Name <span className="text-red-500">*</span></Label>
                <Input
                  id="service-item-name"
                  placeholder="e.g. Annual Maintenance Contract — HVAC System"
                  value={serviceItemName}
                  onChange={(e) => setServiceItemName(e.target.value)}
                />
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <Label>Coverage Type <span className="text-red-500">*</span></Label>
                <div className="flex gap-3">
                  <label className="flex items-center gap-2 text-sm cursor-pointer">
                    <input
                      type="radio"
                      name="amc-coverage"
                      checked={amcCoverageType === "comprehensive"}
                      onChange={() => setAmcCoverageType("comprehensive")}
                    />
                    Comprehensive (labour + parts)
                  </label>
                  <label className="flex items-center gap-2 text-sm cursor-pointer">
                    <input
                      type="radio"
                      name="amc-coverage"
                      checked={amcCoverageType === "labour_only"}
                      onChange={() => setAmcCoverageType("labour_only")}
                    />
                    Labour-only
                  </label>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="amc-start">Start Date <span className="text-red-500">*</span></Label>
                <Input
                  id="amc-start"
                  type="date"
                  value={amcStartDate}
                  onChange={(e) => handleAmcStartDateChange(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="amc-end">End Date <span className="text-red-500">*</span></Label>
                <Input
                  id="amc-end"
                  type="date"
                  value={amcEndDate}
                  onChange={(e) => setAmcEndDate(e.target.value)}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="amc-visits">Visits Covered <span className="text-red-500">*</span></Label>
                <Input
                  id="amc-visits"
                  type="number"
                  min="1"
                  placeholder="e.g. 4"
                  value={amcVisitsCovered}
                  onChange={(e) => setAmcVisitsCovered(e.target.value)}
                  disabled={amcUnlimited}
                />
                <label className="flex items-center gap-2 text-xs cursor-pointer pt-1">
                  <Checkbox
                    checked={amcUnlimited}
                    onCheckedChange={(c) => setAmcUnlimited(Boolean(c))}
                  />
                  Unlimited visits
                </label>
              </div>

            </div>

            {/* Assets covered — one line per asset, each on its own payment schedule */}
            <div className={`${amcWizard ? "" : "border-t pt-4"} space-y-3 ${showStep("billing")}`}>
              <div>
                <p className="text-sm font-medium">Assets covered <span className="text-red-500">*</span></p>
                <p className="text-xs text-muted-foreground">
                  One line per asset. Each line becomes its own PO with its own cycles, visits and invoices.
                </p>
              </div>
              {hasProposal && (
                <div className="rounded-md border border-blue-200 bg-blue-50 p-2 text-xs text-blue-900">
                  Filled in from the proposal. Change anything that differs from what was agreed, including the asset.
                  The value can be lowered, but not raised above the proposal.
                </div>
              )}
              {amcLines.map((l, idx) => {
                const c = amcLineCalc(l);
                const takenByOthers = new Set(amcLines.filter((x) => x.id !== l.id).map((x) => x.assetId));
                return (
                  <div key={l.id} className="rounded-lg border p-3 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground">
                        {amcLines.length > 1 ? `Line ${idx + 1}` : "Asset"}
                      </span>
                      {amcLines.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeAmcLine(l.id)}
                          className="text-muted-foreground hover:text-destructive"
                          aria-label={`Remove line ${idx + 1}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      <Label>Linked Asset <span className="text-red-500">*</span></Label>
                      <SearchableSelect
                        options={assets
                          .filter((a) => !takenByOthers.has(a.id))
                          .map((a) => ({
                            value: a.id,
                            label: `${a.name}${a.asset_code ? ` (${a.asset_code})` : ""}`,
                            badge: a.status === "maintenance" ? { text: "Maintenance", className: "bg-amber-100 text-amber-800" } : undefined,
                            // Similar units share names; the model and serial tell them apart.
                            detail: [
                              [a.make, a.model].filter(Boolean).join(" ") || null,
                              a.serial_number ? `Serial ${a.serial_number}` : null,
                            ].filter(Boolean).join(" · ") || undefined,
                          }))}
                        value={l.assetId}
                        onValueChange={(v) => handleAssetSelect(l.id, v)}
                                                placeholder="Select the asset this line covers..."
                        emptyMessage="No assets found"
                      />
                      <AssetOverlapNote conflicts={l.assetId ? amcOverlaps[l.assetId] : undefined} />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="space-y-1.5">
                        <Label className="text-xs">Payment Frequency <span className="text-red-500">*</span></Label>
                        <Select
                          value={l.billingCycle}
                          onValueChange={(v) => updateAmcLine(l.id, { billingCycle: v as ServicePoBillingCycle })}
                        >
                          <SelectTrigger><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {SERVICE_PO_BILLING_CYCLES.map((cy) => (
                              <SelectItem key={cy} value={cy}>{BILLING_CYCLE_LABELS[cy]}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      {l.billingCycle !== "yearly" && (
                        <div className="space-y-1.5 sm:col-span-3">
                          <Label className="text-xs">Total contract value (pre-GST)</Label>
                          <Input
                            type="number"
                            min="0"
                            step="0.01"
                            placeholder="Enter the whole contract value to split it across the payments"
                            value={l.totalEntry || (c.fullTotal > 0 ? String(Math.round(c.fullTotal * 100) / 100) : "")}
                            onChange={(e) => {
                              const v = e.target.value;
                              const n = parseFloat(v);
                              updateAmcLine(l.id, {
                                totalEntry: v,
                                perCycleCost: n > 0 ? String(Math.round((n / c.fullCount) * 100) / 100) : "",
                              });
                            }}
                          />
                          <p className="text-xs text-muted-foreground">
                            {parseFloat(l.totalEntry ?? "") > 0
                              ? `Split into ${c.fullCount} ${CYCLE_UNIT_LABEL[l.billingCycle]}${c.fullCount === 1 ? "" : "s"}, each ${formatCurrency(c.cost)} before GST.${Math.abs(c.fullTotal - parseFloat(l.totalEntry!)) > 0.01 ? ` It does not divide evenly, so the contract comes to ${formatCurrency(c.fullTotal)}.` : ""}`
                              : c.derived ? `Divided by the ${c.fullCount} payments in the contract period to fill in the cost below.` : "Set the contract dates first so the payments can be counted."}
                          </p>
                        </div>
                      )}
                      <div className="space-y-1.5">
                        <Label className="text-xs">
                          {CYCLE_COST_LABEL[l.billingCycle]} (pre-GST) <span className="text-red-500">*</span>
                        </Label>
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="0.00"
                          value={l.perCycleCost}
                          onChange={(e) => updateAmcLine(l.id, { perCycleCost: e.target.value, totalEntry: "" })}
                        />
                        {l.proposalTotal != null && (
                          <p className={`text-xs ${c.fullTotal > l.proposalTotal + PROPOSAL_CAP_TOLERANCE ? "text-red-600" : "text-muted-foreground"}`}>
                            Proposal value {formatCurrency(l.proposalTotal)} before GST. If it was agreed lower, enter the lower amount — it can&apos;t be higher.
                          </p>
                        )}
                      </div>
                      {l.billingCycle !== "yearly" && (
                        <div className="space-y-1.5">
                          <Label className="text-xs">Number of {CYCLE_UNIT_LABEL[l.billingCycle]}s</Label>
                          <Input
                            type="number"
                            min="1"
                            step="1"
                            // Derived from the contract period; overridable for irregular terms.
                            placeholder={c.derived ? String(c.derived) : "Set the contract dates"}
                            value={l.cycleCountOverride}
                            onChange={(e) => updateAmcLine(l.id, { cycleCountOverride: e.target.value })}
                          />
                        </div>
                      )}
                    </div>
                    {c.cost > 0 && (
                      <p className="text-xs text-muted-foreground">
                        {c.count} × {formatCurrency(c.cost)} per {CYCLE_UNIT_LABEL[l.billingCycle]} ={" "}
                        <span className="font-medium text-foreground">{formatCurrency(c.total)}</span>
                        {c.count > 1 && ` · ${c.count} separate vendor invoices, each needing its own service report`}
                      </p>
                    )}
                  </div>
                );
              })}
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={addAmcLine}>
                  <Plus className="h-4 w-4 mr-1" /> Add asset
                </Button>
                {amcLines.length > 1 && (
                  <Button type="button" variant="ghost" size="sm" onClick={copyFirstAmcLineToAll}>
                    Copy first line&apos;s payment terms to all
                  </Button>
                )}
              </div>
              {amcContractTotal > 0 && (
                <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
                  <span className="text-muted-foreground">Total commitment: </span>
                  <span className="font-semibold">{formatCurrency(amcContractTotal)}</span>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    This is the figure counted against the AMC budget.
                    {amcLines.length > 1 && ` After approval you can order each of the ${amcLines.length} lines as its own PO.`}
                  </p>
                </div>
              )}
            </div>

            {/* What the vendor will bill, in plain numbers, so the figures can be sanity-checked before moving on */}
            {amcWizard && stepKey === "billing" && amcContractTotal > 0 && (
              <div className="rounded-lg border bg-muted/30 px-3 py-2.5 text-sm space-y-1">
                <p className="font-medium">What the vendor will bill</p>
                {amcLines.filter((l) => parseFloat(l.perCycleCost) > 0).map((l) => {
                  const c = amcLineCalc(l);
                  const asset = assets.find((a) => a.id === l.assetId)?.name ?? "This asset";
                  return (
                    <p key={l.id} className="text-xs text-muted-foreground">
                      {asset}: {c.count} bill{c.count === 1 ? "" : "s"} of {formatCurrency(c.cost)} before GST
                      {" "}(about {formatCurrency(c.cost * 1.18)} with 18% GST on each invoice).
                    </p>
                  );
                })}
                <p className="text-xs text-muted-foreground">Enter the amount before GST. The vendor adds GST on every invoice.</p>
              </div>
            )}

            {/* Vendor Contact Hierarchy */}
            <div className={`${amcWizard ? "" : "border-t pt-4"} space-y-3 ${showStep("contacts")}`}>
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium">Vendor Service Contacts</p>
                <p className="text-xs text-muted-foreground">L1 primary · L2 / L3 escalation</p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs">L1 Contact Name <span className="text-red-500">*</span></Label>
                  <Input
                    placeholder="Primary service rep"
                    value={amcContactName}
                    onChange={(e) => setAmcContactName(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">L1 Helpline / Phone <span className="text-red-500">*</span></Label>
                  <Input
                    placeholder="+91 ..."
                    value={amcHelpline}
                    onChange={(e) => setAmcHelpline(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label className="text-xs">L1 Email</Label>
                  <Input
                    type="email"
                    placeholder="support@vendor.com"
                    value={amcContactEmail}
                    onChange={(e) => setAmcContactEmail(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">L2 Escalation Name</Label>
                  <Input value={amcEscalationName} onChange={(e) => setAmcEscalationName(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">L2 Phone</Label>
                  <Input value={amcEscalationPhone} onChange={(e) => setAmcEscalationPhone(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">L3 Escalation Name</Label>
                  <Input value={amcEscalation2Name} onChange={(e) => setAmcEscalation2Name(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">L3 Phone</Label>
                  <Input value={amcEscalation2Phone} onChange={(e) => setAmcEscalation2Phone(e.target.value)} />
                </div>
              </div>
            </div>

            {/* Advance Request (optional) */}
            <div className={`border-t pt-4 space-y-2 ${showStep("billing")}`}>
              <label className="flex items-center gap-2 cursor-pointer">
                <Checkbox checked={advanceRequired} onCheckedChange={(c) => { setAdvanceRequired(Boolean(c)); setAdvanceExpanded(Boolean(c)); }} />
                <span className="text-sm font-medium">Vendor is requesting an advance payment</span>
              </label>
              {advanceRequired && (
                <div className="pl-6 space-y-3">
                  <p className="text-xs text-muted-foreground">
                    Admin will review and approve the advance on the resulting PO before accounts can pay.
                  </p>
                  <button
                    type="button"
                    className="text-xs text-blue-600 underline flex items-center gap-1"
                    onClick={() => setAdvanceExpanded((x) => !x)}
                  >
                    {advanceExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                    {advanceExpanded ? "Hide" : "Show"} advance details
                  </button>
                  {advanceExpanded && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label className="text-xs">Advance Amount <span className="text-red-500">*</span></Label>
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="0.00"
                          value={advanceAmount}
                          onChange={(e) => setAdvanceAmount(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs">Payment Mode <span className="text-red-500">*</span></Label>
                        <Select value={advanceMode || "__none__"} onValueChange={(v) => setAdvanceMode(v === "__none__" ? "" : v as typeof advanceMode)}>
                          <SelectTrigger><SelectValue placeholder="Select..." /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="__none__" disabled>Select...</SelectItem>
                            <SelectItem value="neft">NEFT</SelectItem>
                            <SelectItem value="rtgs">RTGS</SelectItem>
                            <SelectItem value="imps">IMPS</SelectItem>
                            <SelectItem value="bank_transfer">Bank Transfer</SelectItem>
                            <SelectItem value="cheque">Cheque</SelectItem>
                            <SelectItem value="cash">Cash</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1.5 sm:col-span-2">
                        <Label className="text-xs">Notes</Label>
                        <Textarea
                          rows={2}
                          placeholder="e.g. 30% advance against PO, balance after first service visit"
                          value={advanceNotes}
                          onChange={(e) => setAdvanceNotes(e.target.value)}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Line Items — hidden for AMC; AMC uses the service block above */}
      {department !== "amc" && (
      <Card>
        <CardHeader className="flex flex-row items-center justify-between pb-3">
          <CardTitle className="text-base">Items <span className="text-red-500">*</span></CardTitle>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const newItem = emptyItem();
                setItems((prev) => [...prev, newItem]);
                setTimeout(() => openCatalogForItem(newItem.id), 0);
              }}
            >
              <Plus className="h-4 w-4 mr-1" /> Add Item
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setItems((prev) => [...prev, { ...emptyItem(), isCustom: true }])}
            >
              <PenLine className="h-4 w-4 mr-1" /> Custom Item
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {items.map((li, idx) => (
            <div key={li.id} className="border rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-muted-foreground">Item {idx + 1}</span>
                <div className="flex gap-2">
                  {!li.isCustom && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openCatalogForItem(li.id)}
                    >
                      <Package className="h-3.5 w-3.5 mr-1" />
                      {li.item_id ? "Change Item" : "Select from Catalog"}
                    </Button>
                  )}
                  {li.isCustom && !li.item_id && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-muted-foreground text-xs h-8"
                      onClick={() => openCatalogForItem(li.id)}
                    >
                      <Package className="h-3.5 w-3.5 mr-1" />
                      Pick from catalog instead
                    </Button>
                  )}
                  {items.length > 1 && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-destructive hover:text-destructive"
                      onClick={() => removeItem(li.id)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </div>

              {/* Status badge */}
              {li.item_id && !li.isCustom && (
                <div className="flex items-center gap-2">
                  <Badge variant="secondary" className="bg-blue-50 text-blue-700 text-xs">
                    From catalog
                  </Badge>
                  <ItemHistoryDialog itemId={li.item_id} itemName={li.item_name} />
                </div>
              )}

              {li.isCustom && (
                <Badge variant="outline" className="border-orange-300 text-orange-700 text-xs">
                  Custom item
                </Badge>
              )}

              {!li.item_id && !li.isCustom && (
                <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
                  Please select an item from the catalog using the button above.
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">Item Name <span className="text-red-500">*</span></Label>
                  {li.isCustom ? (
                    <Input
                      placeholder="Describe the item (e.g. 5-drawer filing cabinet)"
                      value={li.item_name}
                      onChange={(e) => updateItem(li.id, "item_name", e.target.value)}
                    />
                  ) : (
                    <Input
                      placeholder="Select from catalog to set item name"
                      value={li.item_name}
                      readOnly={true}
                      className="bg-muted/50"
                    />
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label className="text-xs">Quantity <span className="text-red-500">*</span></Label>
                    <Input
                      type="number"
                      min="1"
                      step="1"
                      placeholder="0"
                      value={li.quantity}
                      onChange={(e) => updateItem(li.id, "quantity", e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Unit</Label>
                    <Select
                      value={li.unit}
                      onValueChange={(v) => updateItem(li.id, "unit", v)}
                      disabled={!!li.item_id && !li.isCustom}
                    >
                      <SelectTrigger className="h-9">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ITEM_UNIT_GROUPS.map((g) => (
                          <SelectGroup key={g.label}>
                            <SelectLabel>{g.label}</SelectLabel>
                            {g.units.map((u) => (
                              <SelectItem key={u} value={u}>{ITEM_UNIT_LABELS[u]}</SelectItem>
                            ))}
                          </SelectGroup>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {/* Price field: visible to admin/manager for catalog items; visible to ALL for custom items */}
                {(canSeePrices || li.isCustom) && (
                  <div className="space-y-1">
                    <Label className="text-xs">
                      Est. Price per Unit (₹){" "}
                      <span className="text-amber-700 font-normal">— pre-GST only</span>
                      {!li.isCustom && li.catalog_standard_price != null && (
                        <span className="ml-1 text-muted-foreground font-normal">
                          — max {formatCurrency(li.catalog_standard_price)}
                        </span>
                      )}
                    </Label>
                    <Input
                      type="number"
                      min="0"
                      max={!li.isCustom && li.catalog_standard_price != null ? li.catalog_standard_price : undefined}
                      step="0.01"
                      placeholder="0.00 (excl. GST)"
                      value={li.estimated_price}
                      className={isPriceOverCeiling(li) ? "border-red-400 focus-visible:ring-red-400" : ""}
                      onChange={(e) => updateItem(li.id, "estimated_price", e.target.value)}
                    />
                    {isPriceOverCeiling(li) && (
                      <p className="text-xs text-red-600 font-medium">
                        ↑ Exceeds catalog price ({formatCurrency(li.catalog_standard_price!)}). Price can only be reduced here — update the catalog to increase it.
                      </p>
                    )}
                  </div>
                )}

                {(canSeePrices || li.isCustom) && li.estimated_price && li.quantity && (
                  <div className="flex items-end pb-0.5">
                    <p className="text-sm text-muted-foreground">
                      Line total:{" "}
                      <span className="font-medium text-foreground">
                        {formatCurrency(parseFloat(li.quantity || "0") * parseFloat(li.estimated_price || "0"))}
                      </span>
                    </p>
                  </div>
                )}

                <div className="space-y-1 sm:col-span-2">
                  <Label className="text-xs">Notes <span className="text-muted-foreground">(carries to PO)</span></Label>
                  <Input
                    placeholder="Brand preference, urgency, etc. — visible on PO"
                    value={li.notes}
                    onChange={(e) => updateItem(li.id, "notes", e.target.value)}
                  />
                </div>

                {/* Suggest to catalog checkbox — custom items only */}
                {li.isCustom && (
                  <div className="flex flex-col gap-2.5 sm:col-span-2 rounded-md border bg-orange-50/50 border-orange-200 px-3 py-2.5">
                    <div className="flex items-center gap-2.5">
                      <Checkbox
                        id={`suggest-${li.id}`}
                        checked={li.suggestCatalog}
                        onCheckedChange={(v) => updateItem(li.id, "suggestCatalog", !!v)}
                      />
                      <label htmlFor={`suggest-${li.id}`} className="text-xs text-muted-foreground cursor-pointer select-none leading-relaxed">
                        Suggest adding this item to the catalog
                        <span className="block text-orange-700/80">Admin will review the suggestion before publishing it</span>
                      </label>
                    </div>
                    {li.suggestCatalog && department === "reimbursement" && (
                      <div className="pl-6 space-y-1">
                        <Label className="text-xs">Which department does this item actually belong to?</Label>
                        <Select
                          value={li.suggestDepartment}
                          onValueChange={(v) => updateItem(li.id, "suggestDepartment", v)}
                        >
                          <SelectTrigger className="h-8 text-xs bg-background">
                            <SelectValue placeholder="Select a department" />
                          </SelectTrigger>
                          <SelectContent>
                            {(["pantry", "maintenance", "administration", "asset"] as const).map((d) => (
                              <SelectItem key={d} value={d}>{PROCUREMENT_DEPARTMENT_LABELS[d]}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}

          {/* Add Item — bottom buttons so users don't need to scroll up */}
          <div className="flex gap-2">
            <Button
              variant="outline"
              className="flex-1 border-dashed"
              onClick={() => {
                const newItem = emptyItem();
                setItems((prev) => [...prev, newItem]);
                setTimeout(() => openCatalogForItem(newItem.id), 0);
              }}
            >
              <Plus className="h-4 w-4 mr-1" /> Add Another Item
            </Button>
            <Button
              variant="outline"
              className="flex-1 border-dashed"
              onClick={() => setItems((prev) => [...prev, { ...emptyItem(), isCustom: true }])}
            >
              <PenLine className="h-4 w-4 mr-1" /> Add Custom Item
            </Button>
          </div>
        </CardContent>
      </Card>
      )}

      {/* Quotations / Estimates — strongly recommended before submit.
          Edit mode omits this: the MR already exists, so its quotations are added
          and removed directly on the detail page rather than staged here. */}
      {!isEdit && (
      <Card className={showStep("proposal")}>
        <CardHeader className="flex flex-row items-center justify-between pb-3">
          <div>
            <CardTitle className="text-base">
              Vendor Quotations / Estimates
            </CardTitle>
            <p className="text-xs text-muted-foreground mt-1">
              Recommended — attach at least one vendor quotation, estimate, or bill so the approver
              has context. PDF / JPG / PNG / WEBP / HEIC (max 50 MB each). You can submit without
              one — the approver will just see a warning.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={addQuotation}>
            <Plus className="h-4 w-4 mr-1" /> Add Quotation
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {quotations.length === 0 && (
            <div className="rounded-lg border-2 border-dashed border-amber-300 bg-amber-50/40 px-4 py-6 text-center">
              <Paperclip className="h-5 w-5 text-amber-500 mx-auto mb-2" />
              <p className="text-sm font-medium text-amber-800">
                No quotations attached yet
              </p>
              <p className="text-xs text-amber-700 mt-1">
                Recommended for new or unusual purchases. You can still submit — the approver will
                see a warning instead of a block.
              </p>
              <Button
                variant="outline"
                size="sm"
                className="mt-3 border-amber-300"
                onClick={addQuotation}
              >
                <Plus className="h-4 w-4 mr-1" /> Add the first quotation
              </Button>
            </div>
          )}
          {quotations.map((q, idx) => (
            <div key={q.id} className="border rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-muted-foreground">
                  Quotation {idx + 1}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-destructive hover:text-destructive"
                  onClick={() => removeQuotation(q.id)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">
                    Vendor Name <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    placeholder="e.g. ABC Suppliers Pvt Ltd"
                    value={q.vendor_name}
                    onChange={(e) => updateQuotation(q.id, "vendor_name", e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">
                    Quoted Amount (₹){" "}
                    <span className="text-amber-700 font-normal">— incl. taxes is fine</span>{" "}
                    <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={q.amount}
                    onChange={(e) => updateQuotation(q.id, "amount", e.target.value)}
                  />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <Label className="text-xs">
                    File <span className="text-red-500">*</span>
                  </Label>
                  <div className="flex items-center gap-2">
                    <Input
                      type="file"
                      accept="application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif"
                      onChange={(e) =>
                        setQuotationFile(q.id, e.target.files?.[0] ?? null)
                      }
                    />
                  </div>
                  {q.file && (
                    <p className="text-xs text-muted-foreground">
                      <FileUp className="inline h-3 w-3 mr-1" />
                      {q.file.name} · {(q.file.size / 1024).toFixed(0)} KB
                    </p>
                  )}
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <Label className="text-xs">
                    Notes <span className="text-muted-foreground">(optional)</span>
                  </Label>
                  <Input
                    placeholder="Discount, validity, lead time…"
                    value={q.notes}
                    onChange={(e) => updateQuotation(q.id, "notes", e.target.value)}
                  />
                </div>
              </div>
            </div>
          ))}
          {quotations.length > 0 && (
            <p className="text-xs text-muted-foreground">
              {validQuotations.length} of {quotations.length} quotation
              {quotations.length === 1 ? "" : "s"} ready to upload.
              {validQuotations.length === 0 && " Each needs a vendor, amount, and file."}
            </p>
          )}
        </CardContent>
      </Card>
      )}

      {amcWizard && stepKey === "running" && (
        <>
          {runningProblem && (
            <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2.5 text-sm text-red-900">{runningProblem}</div>
          )}
          {!runningProblem && (
            <AmcRunningStep
              schedule={runningSchedule}
              unit={CYCLE_UNIT_LABEL[amcLines[0].billingCycle]}
              perCycleTotal={amcLines.reduce((sum, l) => sum + (parseFloat(l.perCycleCost) || 0), 0)}
              opening={openingCycles}
              maxSettled={maxSettled}
              onOpening={setAmcOpeningCycles}
              visits={openingVisits}
              visitsCovered={amcUnlimited ? null : (parseInt(amcVisitsCovered) || null)}
              onVisits={setAmcOpeningVisits}
              today={todayIso}
            />
          )}
        </>
      )}

      {amcWizard && stepKey === "review" && (
        <AmcReviewCard
          company={companies.find((c) => c.id === companyId)?.name ?? "—"}
          contractName={serviceItemName.trim() || "—"}
          coverage={amcCoverageType === "labour_only" ? "Labour only (parts extra)" : "Comprehensive (parts and labour)"}
          start={amcStartDate}
          end={amcEndDate}
          length={contractLengthText(amcStartDate, amcEndDate)}
          visits={amcUnlimited ? "Unlimited" : `${amcVisitsCovered} a year`}
          lines={amcLines.map((l) => {
            const c = amcLineCalc(l);
            return {
              asset: assets.find((a) => a.id === l.assetId)?.name ?? "Asset",
              frequency: CYCLE_UNIT_LABEL[l.billingCycle] + (c.count > 1 ? "s" : ""),
              count: c.count,
              perCycle: c.cost,
              total: c.total,
            };
          })}
          total={amcContractTotal}
          running={openingCycles > 0 ? {
            fullTotal: amcFullTotal, paidTotal: amcPaidTotal, cyclesDone: openingCycles,
            cyclesTotal: amcLineCalc(amcLines[0]).fullCount, visitsDone: openingVisits,
          } : undefined}
          contact={[amcContactName.trim(), amcHelpline.trim()].filter(Boolean).join(" · ") || "—"}
          advance={advanceRequired && parseFloat(advanceAmount) > 0 ? formatCurrency(parseFloat(advanceAmount)) : null}
          proposals={validQuotations.length}
        />
      )}

      {/* Summary & Actions */}
      <Card className={showStep("review")}>
        <CardContent className="pt-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          {department === "amc" ? (
            <div>
              <p className="text-sm text-muted-foreground">Total AMC Commitment</p>
              <p className="text-xl font-bold">
                {amcContractTotal > 0 ? formatCurrency(amcContractTotal) : "—"}
              </p>
              {openingCycles > 0 && amcFullTotal > 0 && (
                <p className="text-xs text-muted-foreground">
                  Full contract {formatCurrency(amcFullTotal)}; {formatCurrency(amcPaidTotal)} already paid before this system.
                </p>
              )}
              {amcContractTotal > 0 && (amcLines.length > 1 || amcLineCalc(amcLines[0]).count > 1) && (
                <p className="text-xs text-muted-foreground">
                  {amcLines.length > 1
                    ? `${amcLines.length} assets, one PO each`
                    : `${amcLineCalc(amcLines[0]).count} × ${formatCurrency(amcLineCalc(amcLines[0]).cost)} per ${CYCLE_UNIT_LABEL[amcLines[0].billingCycle]}`}
                </p>
              )}
            </div>
          ) : (canSeePrices || items.some((li) => li.isCustom && li.estimated_price)) ? (
            <div>
              <p className="text-sm text-muted-foreground">Total Estimated</p>
              <p className="text-xl font-bold">
                {totalEstimated > 0 ? formatCurrency(totalEstimated) : "—"}
              </p>
            </div>
          ) : (
            <div>
              <p className="text-sm text-muted-foreground">{items.length} item{items.length !== 1 ? "s" : ""} added</p>
            </div>
          )}
          <div className="flex gap-2">
            {isEdit ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => router.push(`/procurement/requests/${pr!.id}`)}
                  disabled={submitting}
                >
                  Cancel
                </Button>
                <Button onClick={handleSave} disabled={submitting}>
                  {submitting ? "Saving..." : "Save Changes"}
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="outline"
                  onClick={handleSaveDraft}
                  disabled={savingDraft || submitting}
                >
                  {savingDraft ? "Saving..." : "Save as Draft"}
                </Button>
                <Button
                  onClick={handleSubmit}
                  disabled={submitting || savingDraft}
                >
                  {submitting ? "Submitting..." : "Submit for Approval"}
                </Button>
              </>
            )}
          </div>
        </CardContent>
      </Card>

      {amcWizard && (
        // pr-20 / pb-24 on small screens keep the buttons clear of the floating help buttons.
        <div className="flex items-center justify-between pr-20 pb-24 lg:pr-0 lg:pb-0">
          <Button variant="outline" onClick={() => (amcStep === 0 ? router.back() : goToAmcStep(amcStep - 1))}>
            {amcStep === 0 ? "Cancel" : "← Back"}
          </Button>
          {amcStep < lastAmcStep && (
            <div className="flex items-center gap-3">
              {stepKey === "proposal" && validQuotations.length === 0 && (
                <span className="text-xs text-muted-foreground">No proposal yet? You can skip.</span>
              )}
              {waitingOnProposal && (
                <span className="text-xs text-amber-800">Choose &quot;Fill in the steps for me&quot; or &quot;Don&apos;t use it&quot; to continue.</span>
              )}
              <Button onClick={nextAmcStep} disabled={waitingOnProposal}>{stepKey === "proposal" ? (validQuotations.length === 0 ? "Skip" : "Next →") : "Next →"}</Button>
            </div>
          )}
        </div>
      )}

      {/* Catalog Picker Dialog */}
      <Dialog
        open={catalogOpen}
        onOpenChange={(open) => {
          if (!open) {
            setItems((prev) => {
              const target = prev.find((li) => li.id === targetItemId);
              if (target && !target.item_id && !target.item_name.trim() && !target.isCustom && prev.length > 1) {
                return prev.filter((li) => li.id !== targetItemId);
              }
              return prev;
            });
            setCatalogOpen(false);
          }
        }}
      >
        <DialogContent className="max-w-lg max-h-[80vh] flex flex-col">
          <DialogHeader>
            <DialogTitle>
              Select from Catalog — {department === "reimbursement" ? "All Departments" : PROCUREMENT_DEPARTMENT_LABELS[department]}
            </DialogTitle>
          </DialogHeader>
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search items..."
              className="pl-9"
              value={catalogSearch}
              onChange={(e) => setCatalogSearch(e.target.value)}
            />
          </div>
          <div className="overflow-y-auto flex-1 space-y-1 mt-2">
            {catalogLoading ? (
              <p className="text-sm text-muted-foreground text-center py-8">Loading...</p>
            ) : catalogItems.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">
                {department === "reimbursement"
                  ? "No matching items found across the catalog"
                  : `No items found in catalog for ${PROCUREMENT_DEPARTMENT_LABELS[department]}`}
              </p>
            ) : (
              catalogItems.map((item) => (
                <button
                  key={item.id}
                  className="w-full text-left px-3 py-2.5 rounded-md hover:bg-muted/60 transition-colors border border-transparent hover:border-border"
                  onClick={() => selectCatalogItem(item)}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-sm">{item.name}</span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      {department === "reimbursement" && (
                        <Badge variant="secondary" className={`text-[10px] px-1.5 py-0 ${PROCUREMENT_DEPARTMENT_COLORS[item.department]}`}>
                          {PROCUREMENT_DEPARTMENT_LABELS[item.department]}
                        </Badge>
                      )}
                      <span className="text-xs text-muted-foreground">{item.unit}</span>
                    </span>
                  </div>
                  {item.standard_price && (
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Std. price: {formatCurrency(item.standard_price)}
                    </p>
                  )}
                  {item.description && (
                    <p className="text-xs text-muted-foreground/80 mt-0.5 italic">{item.description}</p>
                  )}
                </button>
              ))
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Quotation warning — shown when submitting without a vendor quotation attached */}
      <Dialog open={showQuotationWarning} onOpenChange={setShowQuotationWarning}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-700">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              No vendor quotation attached
            </DialogTitle>
            <DialogDescription>
              This request has no vendor quotation or estimate attached. You can still submit it —
              the approver will see a warning, not a block. New or unusual purchases should have a
              quotation attached.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-col sm:flex-row gap-2">
            <Button
              variant="outline"
              className="w-full sm:w-auto"
              onClick={() => setShowQuotationWarning(false)}
            >
              Go back and attach one
            </Button>
            <Button
              variant="destructive"
              className="w-full sm:w-auto"
              onClick={() => { setShowQuotationWarning(false); continueSubmitAfterQuotationCheck(); }}
            >
              Submit without a quotation
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Price warning dialog — shown when items are submitted without an estimated price */}
      <Dialog open={showPriceWarning} onOpenChange={setShowPriceWarning}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-700">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              Items missing estimated price
            </DialogTitle>
            <DialogDescription>
              The following items have no estimated price. Without a price the MR total will be
              understated and the linked PO will have ₹0 line items — making it impossible to
              track spend accurately.
            </DialogDescription>
          </DialogHeader>
          <ul className="text-sm rounded-md bg-amber-50 border border-amber-200 px-4 py-3 space-y-1 max-h-40 overflow-y-auto">
            {missingPriceItems.map((name) => (
              <li key={name} className="text-amber-800">• {name}</li>
            ))}
          </ul>
          <DialogFooter className="flex-col sm:flex-row gap-2">
            <Button
              variant="outline"
              className="w-full sm:w-auto"
              onClick={() => setShowPriceWarning(false)}
            >
              Go back and fill prices
            </Button>
            <Button
              variant="destructive"
              className="w-full sm:w-auto"
              onClick={() => { setShowPriceWarning(false); doSubmit(); }}
            >
              Submit without prices
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Pre-GST confirm — soft alert before submit reminding user prices must exclude GST */}
      <Dialog open={showPreGstConfirm} onOpenChange={setShowPreGstConfirm}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-amber-700">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              Confirm prices are pre-GST
            </DialogTitle>
            <DialogDescription>
              Please confirm that every estimated price you entered is the <strong>base amount excluding GST</strong>.
              GST is captured separately when the vendor invoice is recorded — entering GST-inclusive prices here inflates
              budgets and PO ceilings.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-col sm:flex-row gap-2">
            <Button
              variant="outline"
              className="w-full sm:w-auto"
              onClick={() => setShowPreGstConfirm(false)}
            >
              Go back and check
            </Button>
            <Button
              className="w-full sm:w-auto bg-green-600 hover:bg-green-700"
              onClick={proceedAfterPreGst}
            >
              Yes, all prices are pre-GST
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
