import { isDeadBillStatus } from "@/lib/constants";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { attachPurchasePos } from "@/lib/procurement/amc-asset-receipts";
import type { AssetForAmc } from "@/lib/procurement/amc-received";
import { computeAmcCommitted } from "@/lib/procurement/amc-budget";
import { amcReportState, withVisitProgress } from "@/lib/procurement/amc-report-state";
import { hidesAmcAmounts, withoutAmounts } from "@/lib/procurement/amc-access";
import { loadRepairBills } from "@/lib/procurement/amc-repair-bill-server";
import { repairStage } from "@/lib/procurement/amc-repair-bill";

function getCurrentFY(date = new Date()): number {
  const month = date.getMonth() + 1;
  return month >= 4 ? date.getFullYear() : date.getFullYear() - 1;
}

function getFYWindow(fyStart: number) {
  return {
    fyStart: new Date(fyStart, 3, 1).toISOString(),
    fyEnd: new Date(fyStart + 1, 2, 31, 23, 59, 59).toISOString(),
  };
}

/**
 * GET /api/procurement/amc
 * Returns service POs linked to AMC material requests that have at least
 * one vendor bill with payment_status = 'paid' or 'partially_paid'.
 * Also returns the current FY AMC budget summary.
 */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  const { searchParams } = new URL(request.url);
  const amcStatus   = searchParams.get("amc_status");
  const locationId  = searchParams.get("location_id");
  const companyId   = searchParams.get("company_id");

  // ── Fetch AMC service POs with vendor bill payment info ──────────────────
  let query = supabase
    .from("purchase_orders")
    .select(`
      id, po_number, po_type, status, amc_status, amc_terminated_at,
      billing_cycle, cycle_count, opening_cycles, unit_cost_per_cycle,
      amc_start_date, amc_end_date,
      amc_visits_covered, amc_visits_used,
      amc_contact_name, amc_helpline_number, amc_contact_email,
      amc_scope_covered, amc_scope_exclusions,
      service_start_date,
      total_ordered_amount, created_at,
      procurement_vendors(id, name),
      locations(id, name),
      companies(id, name, brand_name),
      purchase_requests(id, pr_number, department, expenditure_type),
      purchase_order_items(id, item_name, unit, linked_asset_id, linked_asset:facility_assets(id, name, asset_code, serial_number, location_id, lifecycle_stage, procurement_po_id)),
      vendor_bills(id, payment_status, approval_status, service_report_id),
      po_service_reports(id, cycle_number, service_date, period_from, period_to, report_file_url),
      linked_asset:facility_assets!purchase_orders_linked_asset_id_fkey(id, name, asset_code, serial_number, location_id, lifecycle_stage, procurement_po_id)
    `)
    .order("created_at", { ascending: false });

  if (companyId) query = query.eq("company_id", companyId);

  const { data: rows, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // ── Filter to AMC contracts ──────────────────────────────────────────────
  // Identity comes from the linked material request (expenditure_type = 'amc'),
  // not from po_type: AMC POs raised before the service-PO flow existed
  // (commit eefcf4e0, 2026-06-20) are still typed 'goods' but are real contracts.
  // Payment state no longer gates visibility — a signed, ordered AMC is a live
  // commitment worth tracking, so it is surfaced and flagged instead of hidden.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let amcRows = (rows ?? []).filter((r: any) => {
    if (r.purchase_requests?.expenditure_type !== "amc") return false;
    if (r.status === "cancelled") return false;
    return Boolean(r.amc_start_date);
  });

  // Recompute live amc_status for each row
  const today = new Date();
  const todayIst = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(today);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  amcRows = amcRows.map((r: any) => {
    // A termination overrides the date maths, as it does on the contract page.
    const computed = r.amc_terminated_at
      ? "terminated"
      : computeAmcStatus(r.amc_start_date, r.amc_end_date, r.amc_visits_covered, r.amc_visits_used ?? 0, today);
    const { vendor_bills: bills, po_service_reports: reports, ...rest } = r;
    // Rejected bills do not consume a billing cycle — that cycle is still unbilled.
    // Matches the cap enforced when a bill is created.
    const liveBills = (bills ?? []).filter(
      (b: { approval_status?: string | null }) => !isDeadBillStatus(b.approval_status)
    );
    return {
      ...rest,
      amc_status: computed,
      payment_state: computePaymentState(liveBills),
      bills_raised: liveBills.length,
      service_reports: [...(reports ?? [])].sort((a, b) => a.cycle_number - b.cycle_number),
      report_state: amcReportState(r, reports ?? [], bills ?? [], todayIst),
    };
  });

  // Apply filters
  if (locationId) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    amcRows = amcRows.filter((r: any) => r.location_id === locationId);
  }
  // Terminated AMCs live on their own tab: the default list is the contracts still in use.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const terminatedCount = amcRows.filter((r: any) => r.amc_status === "terminated").length;
  if (amcStatus) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    amcRows = amcRows.filter((r: any) => r.amc_status === amcStatus);
  } else {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    amcRows = amcRows.filter((r: any) => r.amc_status !== "terminated");
  }

  // ── AMC annual budget summary (for budget banner on the page) ────────────
  // Budget is company-scoped — only computed when a single company is selected,
  // since a combined AMC budget across two separate legal entities is meaningless.
  const canSeeBudget = ["admin", "manager"].includes(dbUser.role) && !!companyId;
  let budgetSummary = null;

  if (canSeeBudget) {
    const currentFY = getCurrentFY();
    const { fyStart, fyEnd } = getFYWindow(currentFY);

    const [{ data: budgetRow }, committedTotal, { data: provisional }] = await Promise.all([
      supabase
        .from("department_budgets")
        .select("monthly_budget, is_active, notes")
        .eq("company_id", companyId!)
        .eq("department", "amc")
        .eq("budget_period", "annual")
        .eq("financial_year", currentFY)
        .is("location_id", null)
        .maybeSingle(),
      computeAmcCommitted(supabase, fyStart, fyEnd, companyId!),
      supabase
        .from("purchase_requests")
        .select("total_estimated_amount")
        .eq("company_id", companyId!)
        .eq("expenditure_type", "amc")
        .gte("created_at", fyStart)
        .lte("created_at", fyEnd)
        .eq("status", "submitted"),
    ]);

    const annualBudget = budgetRow?.monthly_budget ? Number(budgetRow.monthly_budget) : null;
    const provisionalTotal = (provisional ?? []).reduce((s, r) => s + Number(r.total_estimated_amount ?? 0), 0);

    budgetSummary = {
      financial_year: currentFY,
      annual_budget: annualBudget,
      is_active: budgetRow?.is_active ?? false,
      committed: committedTotal,
      provisional: provisionalTotal,
      utilisation_pct: annualBudget ? Math.round((committedTotal / annualBudget) * 100) : null,
      is_over_budget: annualBudget != null && committedTotal > annualBudget,
    };
  }

  // Warning data only: where each linked asset was bought and whether its goods arrived.
  const linkedAssets = (amcRows as unknown as Array<{ linked_asset?: AssetForAmc | null; purchase_order_items?: Array<{ linked_asset?: AssetForAmc | null }> }>)
    .flatMap((r) => [r.linked_asset, ...(r.purchase_order_items ?? []).map((i) => i.linked_asset)])
    .filter(Boolean) as AssetForAmc[];
  await attachPurchasePos(supabase, linkedAssets);

  // Breakdowns still needing someone: no vendor report yet, cover to confirm, or not covered
  // (a separate bill is due). A failure here, such as the columns not existing yet, only
  // hides the chips; it must never take the list down.
  const poIds = (amcRows as Array<{ id: string }>).map((r) => r.id);
  const openBreakdowns = new Map<string, unknown[]>();
  if (poIds.length) {
    const { data: bds, error: bdError } = await supabase
      .from("amc_service_events")
      .select("id, po_id, event_date, issue_description, cover_status, asset:facility_assets!amc_service_events_asset_id_fkey(asset_code, name)")
      .in("po_id", poIds)
      .eq("event_type", "breakdown")
      .is("voided_at", null)
      .or("cover_status.is.null,cover_status.neq.covered")
      .order("event_date", { ascending: false });
    if (!bdError) {
      const repairBills = await loadRepairBills((bds ?? []).filter((b) => b.cover_status === "not_covered").map((b) => b.id));
      for (const b0 of bds ?? []) {
        const bills = repairBills.get(b0.id) ?? [];
        // Once its repair bill is paid a not-covered breakdown has nothing left to do.
        if (b0.cover_status === "not_covered" && repairStage(bills) === "paid") continue;
        const b = { ...b0, repair_bills: bills };
        const list = openBreakdowns.get(b.po_id) ?? [];
        list.push(b);
        openBreakdowns.set(b.po_id, list);
      }
    }
  }
  // Visit reports already in, so a cycle needing several can say how many.
  const reportEvents = new Map<string, Array<{ asset_id: string | null; event_type: string; event_date: string; report_file_url: string | null }>>();
  if (poIds.length) {
    const { data: evs } = await supabase
      .from("amc_service_events")
      .select("po_id, asset_id, event_type, event_date, report_file_url")
      .in("po_id", poIds)
      .in("event_type", ["preventive", "annual_service"])
      .not("report_file_url", "is", null)
      .is("voided_at", null);
    for (const e of evs ?? []) {
      const list = reportEvents.get(e.po_id) ?? [];
      list.push(e);
      reportEvents.set(e.po_id, list);
    }
  }
  const withProgress = (amcRows as unknown as Array<Record<string, unknown> & { id: string; purchase_order_items?: Array<{ linked_asset_id?: string | null }> }>).map((r) => {
    const assetIds = Array.from(new Set((r.purchase_order_items ?? []).map((i) => i.linked_asset_id).filter(Boolean) as string[]));
    return { ...r, report_state: withVisitProgress(r.report_state as never, r as never, reportEvents.get(r.id) ?? [], assetIds) };
  });
  const withBreakdowns = withProgress.map((r) => ({ ...r, breakdowns: openBreakdowns.get(r.id) ?? [] }));

  const data = hidesAmcAmounts(dbUser.role) ? withBreakdowns.map(withoutAmounts) : withBreakdowns;
  return NextResponse.json({ data, budget: budgetSummary, terminated_count: terminatedCount });
}

/**
 * Payment state of an AMC contract, derived from its vendor bills.
 * Contracts are listed regardless of payment; this drives the UI badge so the
 * paid/unpaid distinction stays visible without hiding live commitments.
 */
function computePaymentState(
  bills: Array<{ payment_status: string | null }> | null | undefined
): "paid" | "partially_paid" | "unpaid" | "no_bill" {
  const rows = bills ?? [];
  if (rows.length === 0) return "no_bill";
  if (rows.some((b) => b.payment_status === "paid")) return "paid";
  if (rows.some((b) => b.payment_status === "partially_paid")) return "partially_paid";
  return "unpaid";
}

function computeAmcStatus(
  startDate: string | null,
  endDate: string | null,
  visitsCovered: number | null,
  visitsUsed: number,
  today: Date
): string {
  if (!startDate) return "inactive";
  const start = new Date(startDate);
  if (today < start) return "inactive";
  if (endDate) {
    const end = new Date(endDate);
    if (today > end) return "expired";
    const daysLeft = Math.floor((end.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
    if (daysLeft <= 60) return "expiring";
  }
  if (visitsCovered !== null && visitsUsed >= visitsCovered) return "exhausted";
  return "active";
}
