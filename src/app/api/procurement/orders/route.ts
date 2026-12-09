import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { z } from "zod";
import { requestAccountVendorProblem } from "@/lib/procurement/billing-accounts-server";
import { ITEM_UNITS } from "@/lib/constants";
import { computeOrderedQtyMap, recalculatePrStatus } from "@/lib/procurement/pr-status";
import { isPaidEarlierRequest } from "@/lib/task-spend-server";
import { canCombineLines, combinedPerCycleCost } from "@/lib/procurement/amc-lines";
import { cycleFromUnit } from "@/lib/procurement/amc-billing";

const createPoItemSchema = z.object({
  pr_item_id: z.string().uuid().nullish(),
  item_id: z.string().uuid().nullish(),
  item_name: z.string().min(1),
  quantity_ordered: z.number().positive(),
  unit: z.enum(ITEM_UNITS),
  unit_price: z.number().min(0).nullish(),
  gst_rate: z.number().min(0).max(28).default(0),
  notes: z.string().nullish(),
});

const advancePaymentSchema = z.object({
  advance_amount: z.number().positive("Advance amount must be greater than 0").nullish(),
  advance_payment_mode: z.enum(["cash", "upi", "bank_transfer"]).nullish(),
  advance_payment_reference: z.string().nullish(),
  advance_notes: z.string().nullish(),
});

const createGoodsPoSchema = z.object({
  po_type: z.literal("goods").optional().default("goods"),
  pr_id: z.string().uuid("A linked Purchase Request is required"),
  vendor_id: z.string().uuid(),
  location_id: z.string().uuid().nullish(),
  expected_delivery_date: z.string().nullish(),
  notes: z.string().nullish(),
  payment_terms: z.string().nullish(),
  terms_and_conditions: z.string().nullish(),
  items: z.array(createPoItemSchema).min(1, "At least one item is required"),
}).merge(advancePaymentSchema).refine(
  (d) => {
    if (!d.expected_delivery_date) return true; // field is optional
    const today = new Date().toISOString().split("T")[0];
    return d.expected_delivery_date >= today;
  },
  {
    message: "Expected delivery date cannot be in the past. Only today or a future date is allowed.",
    path: ["expected_delivery_date"],
  },
);

const createServicePoSchema = z.object({
  po_type: z.literal("service"),
  // When a service PO is created from an approved AMC MR, the MR id is carried
  // through so the audit trail and PR-status recalc work the same as goods —
  // company_id is inherited from that PR in that case. When there is no
  // parent PR (a standalone service PO), company_id must be supplied directly.
  pr_id: z.string().uuid().nullish(),
  // Which request line this PO fulfils. Optional while a request has a single
  // line (that line is used); required once a request carries several.
  pr_item_id: z.string().uuid().nullish(),
  // Combined PO: several request lines (one asset each) ordered as one PO. Cost, cycles
  // and frequency are then taken from the lines, not from the body.
  pr_item_ids: z.array(z.string().uuid()).min(2).nullish(),
  company_id: z.string().uuid().nullish(),
  vendor_id: z.string().uuid(),
  location_id: z.string().uuid().nullish(),
  service_start_date: z.string().min(1, "Service start date is required"),
  billing_cycle: z.enum(["monthly", "quarterly", "half_yearly", "yearly"]),
  cycle_count: z.number().int().positive("Number of cycles must be at least 1"),
  unit_cost_per_cycle: z.number().positive("Cost per cycle must be greater than 0"),
  service_item_name: z.string().min(1, "Service description is required"),
  item_id: z.string().uuid().nullish(),
  gst_rate: z.number().min(0).max(28).default(0),
  notes: z.string().nullish(),
  payment_terms: z.string().nullish(),
  terms_and_conditions: z.string().nullish(),
  // AMC fields (optional — for AMC contracts)
  amc_start_date: z.string().nullish(),
  amc_end_date: z.string().nullish(),
  amc_visits_covered: z.number().int().positive().nullish(),
  amc_contact_name: z.string().nullish(),
  amc_helpline_number: z.string().nullish(),
  amc_contact_email: z.string().email().nullish().or(z.literal("").transform(() => null)),
  linked_asset_id: z.string().uuid().nullish(),
  amc_coverage_type: z.enum(["comprehensive", "labour_only"]).nullish(),
  // Escalation contacts
  amc_escalation_name: z.string().nullish(),
  amc_escalation_phone: z.string().nullish(),
  amc_escalation2_name: z.string().nullish(),
  amc_escalation2_phone: z.string().nullish(),
}).merge(advancePaymentSchema).refine(
  (d) => !!d.pr_id || !!d.company_id,
  { message: "Select which company this order is for", path: ["company_id"] }
);

// Helper: apply shared filters to any purchase_orders query
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyPoFilters(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query: any,
  opts: {
    status?: string | null;
    vendorId?: string | null;
    locationId?: string | null;
    companyId?: string | null;
    prId?: string | null;
    advanceStatus?: string | null;
    search?: string;
    prIdsFromDept?: string[] | null;
    monthStart?: string | null;
    monthEnd?: string | null;
    // Opt-in: "active" hides fully cancelled POs, "cancelled" shows cancelled + partially
    // cancelled ones. Omitted = no restriction, so other callers of this route are unchanged.
    view?: "active" | "cancelled" | null;
  }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
): any {
  const { status, vendorId, locationId, prId, advanceStatus, search, prIdsFromDept, monthStart, monthEnd, companyId, view } = opts;
  if (view === "active") query = query.neq("status", "cancelled");
  else if (view === "cancelled") query = query.in("status", ["cancelled", "partially_cancelled"]);
  if (status) query = query.eq("status", status);
  if (vendorId) query = query.eq("vendor_id", vendorId);
  if (locationId) query = query.eq("location_id", locationId);
  if (companyId) query = query.eq("company_id", companyId);
  if (prId) query = query.eq("pr_id", prId);
  if (advanceStatus) query = query.eq("advance_status", advanceStatus);
  // Department filter: pre-resolved to a list of PR IDs
  if (prIdsFromDept) {
    if (prIdsFromDept.length === 0) {
      // No PRs found for this dept — force no results
      query = query.eq("id", "00000000-0000-0000-0000-000000000000");
    } else {
      query = query.in("pr_id", prIdsFromDept);
    }
  }
  if (monthStart) query = query.gte("created_at", monthStart);
  if (monthEnd) query = query.lt("created_at", monthEnd);
  if (search && search.length >= 3) {
    // vendorIds are resolved before calling this helper
  }
  return query;
}

export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  const { searchParams } = new URL(request.url);
  const status = searchParams.get("status");
  const vendorId = searchParams.get("vendor_id");
  const locationId = searchParams.get("location_id");
  const companyId = searchParams.get("company_id");
  const prId = searchParams.get("pr_id");
  const advanceStatus = searchParams.get("advance_status");
  const department = searchParams.get("department");
  const month = searchParams.get("month"); // YYYY-MM
  const includeTotals = searchParams.get("include_totals") === "true";
  const viewParam = searchParams.get("view");
  const view: "active" | "cancelled" | null =
    viewParam === "active" || viewParam === "cancelled" ? viewParam : null;
  const search = searchParams.get("search")?.trim() ?? "";
  const page = Math.max(1, parseInt(searchParams.get("page") || "1"));
  const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") || "25")));
  const offset = (page - 1) * limit;

  // ── Resolve department → PR IDs (goods POs only; service POs have no PR) ──
  let prIdsFromDept: string[] | null = null;
  if (department) {
    const { data: matchingPrs } = await supabase
      .from("purchase_requests")
      .select("id")
      .eq("department", department);
    prIdsFromDept = (matchingPrs ?? []).map((r: { id: string }) => r.id);
  }

  // ── Resolve month → UTC date range ─────────────────────────────────────────
  let monthStart: string | null = null;
  let monthEnd: string | null = null;
  if (month && /^\d{4}-\d{2}$/.test(month)) {
    const [yr, mo] = month.split("-").map(Number);
    monthStart = `${month}-01T00:00:00.000Z`;
    const nextMo = mo === 12 ? 1 : mo + 1;
    const nextYr = mo === 12 ? yr + 1 : yr;
    monthEnd = `${String(nextYr).padStart(4, "0")}-${String(nextMo).padStart(2, "0")}-01T00:00:00.000Z`;
  }

  // ── Resolve search → vendor IDs ────────────────────────────────────────────
  let vendorIdsFromSearch: string[] | null = null;
  if (search.length >= 3) {
    const { data: matchingVendors } = await supabase
      .from("procurement_vendors")
      .select("id")
      .ilike("name", `%${search}%`);
    vendorIdsFromSearch = (matchingVendors ?? []).map((v: { id: string }) => v.id);
  }

  const filterOpts = { status, vendorId, locationId, companyId, prId, advanceStatus, prIdsFromDept, monthStart, monthEnd, view };

  // ── Main paginated query ────────────────────────────────────────────────────
  let query = supabase
    .from("purchase_orders")
    .select(
      `*, procurement_vendors(id, name), locations(id, name), companies(id, name, brand_name), orderer:users!purchase_orders_ordered_by_fkey(id, full_name, email), purchase_requests(id, pr_number, department)`,
      { count: "exact" }
    )
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  query = applyPoFilters(query, filterOpts);

  // Apply search (vendor IDs already resolved above)
  if (search.length >= 3) {
    if (vendorIdsFromSearch && vendorIdsFromSearch.length > 0) {
      query = query.or(`po_number.ilike.%${search}%,vendor_id.in.(${vendorIdsFromSearch.join(",")})`);
    } else {
      query = query.ilike("po_number", `%${search}%`);
    }
  }

  const { data, error, count } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // ── Totals query (all matching rows, no pagination) ─────────────────────────
  let totals: {
    totalExGst: number;
    totalInclGst: number;
    poCount: number;
    budget: number | null;
    budgetBalance: number | null;
  } | null = null;

  if (includeTotals) {
    let totalsQuery = supabase
      .from("purchase_orders")
      .select("total_ordered_amount, total_amount_with_gst");

    totalsQuery = applyPoFilters(totalsQuery, filterOpts);
    // Cancelled tab: total only the fully cancelled POs. A partially cancelled PO stores just
    // its reduced amount (not what was cancelled), so it is listed but never summed here.
    if (view === "cancelled") totalsQuery = totalsQuery.eq("status", "cancelled");

    if (search.length >= 3) {
      if (vendorIdsFromSearch && vendorIdsFromSearch.length > 0) {
        totalsQuery = totalsQuery.or(`po_number.ilike.%${search}%,vendor_id.in.(${vendorIdsFromSearch.join(",")})`);
      } else {
        totalsQuery = totalsQuery.ilike("po_number", `%${search}%`);
      }
    }

    // Run PO totals + optional budget fetch in parallel
    const [{ data: allPos }, budgetRow] = await Promise.all([
      totalsQuery,
      // Only fetch budget when department + month + company are all selected —
      // department_budgets is now scoped per company_id (00540_procurement_company_scoping.sql).
      (department && month && companyId && view !== "cancelled")
        ? supabase
            .from("department_budgets")
            .select("monthly_budget, is_active")
            .eq("department", department)
            .eq("company_id", companyId)
            .is("location_id", null)
            .single()
        : Promise.resolve({ data: null }),
    ]);

    const totalExGst = allPos?.reduce((s, p) => s + Number(p.total_ordered_amount ?? 0), 0) ?? 0;
    const totalInclGst = allPos?.reduce((s, p) => s + Number(p.total_amount_with_gst ?? 0), 0) ?? 0;
    const budget = budgetRow.data?.monthly_budget != null
      ? Number(budgetRow.data.monthly_budget)
      : null;

    totals = {
      totalExGst,
      totalInclGst,
      poCount: allPos?.length ?? 0,
      budget,
      budgetBalance: budget !== null ? budget - totalExGst : null,
    };
  }

  return NextResponse.json({
    data,
    pagination: {
      page,
      limit,
      total: count ?? 0,
      totalPages: Math.ceil((count ?? 0) / limit),
    },
    totals,
  });
}

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });
  if (!["admin", "manager", "office_admin"].includes(dbUser.role)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  const body = await request.json();

  // ── Route to goods or service PO handler ──────────────────────────────────
  const poType = body?.po_type ?? "goods";

  if (poType === "service") {
    // ── SERVICE PO ────────────────────────────────────────────────────────────
    const parsed = createServicePoSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
    }

    // company_id is inherited from the parent PR when this service PO was
    // created from one (e.g. an approved AMC MR); otherwise it's the
    // standalone value supplied in the request — enforced by the schema
    // refine() above. po_number is trigger-assigned, company-scoped.
    let servicePoCompanyId = parsed.data.company_id ?? null;
    let servicePrItemId: string | null = null;
    let openingCycles = 0;
    let openingVisits = 0;
    // What the PO will actually be created with. A combined PO overrides the body's
    // schedule and cost with the sum of its lines.
    const svc = {
      billingCycle: parsed.data.billing_cycle,
      cycleCount: parsed.data.cycle_count,
      unitCost: parsed.data.unit_cost_per_cycle,
      linkedAssetId: parsed.data.linked_asset_id ?? null,
    };
    let fromAmcRequest = false;
    let combinedLines: Array<{ id: string; item_name: string; quantity: number; unit: string; estimated_price: number; linked_asset_id: string }> = [];
    if (parsed.data.pr_id) {
      const { data: parentPr, error: parentPrError } = await supabase
        .from("purchase_requests")
        .select("company_id, status, department, expenditure_type, opening_cycles, opening_visits")
        .eq("id", parsed.data.pr_id)
        .single();
      if (parentPrError || !parentPr) {
        return NextResponse.json({ error: "Purchase request not found" }, { status: 404 });
      }
      if (await isPaidEarlierRequest(supabase, parsed.data.pr_id)) {
        return NextResponse.json({ error: "This is a record of a past payment, so there is nothing to order" }, { status: 422 });
      }
      fromAmcRequest = parentPr.department === "amc" || parentPr.expenditure_type === "amc";
      // Mirror of the goods-PO guard: a service PO that points at a request must
      // come from an AMC request, and one that is actually ready to order.
      if (parentPr.department !== "amc" && parentPr.expenditure_type !== "amc") {
        return NextResponse.json({
          error: "Only AMC requests are ordered through a service PO. Use Create PO on the request to open the right form.",
        }, { status: 422 });
      }
      if (!["approved", "partially_ordered"].includes(parentPr.status)) {
        return NextResponse.json({
          error: "A Purchase Order can only be created from an approved or partially ordered Purchase Request",
        }, { status: 422 });
      }
      servicePoCompanyId = parentPr.company_id;
      // A contract that was already running keeps its starting point on the PO.
      openingCycles = Number(parentPr.opening_cycles ?? 0);
      openingVisits = Number(parentPr.opening_visits ?? 0);

      // Tie this PO to the request line(s) it fulfils. Without the link the request
      // never registers as ordered, stays "approved", and can be ordered again.
      const { data: prLines } = await supabase
        .from("purchase_request_items")
        .select("id, item_name, quantity, unit, estimated_price, linked_asset_id")
        .eq("pr_id", parsed.data.pr_id);

      if (parsed.data.pr_item_ids?.length) {
        // ── Combined PO ──
        const wanted = new Set(parsed.data.pr_item_ids);
        const picked = (prLines ?? []).filter((l) => wanted.has(l.id));
        if (picked.length !== wanted.size) {
          return NextResponse.json({ error: "One of those lines does not belong to this request" }, { status: 422 });
        }
        const orderedMap = await computeOrderedQtyMap(supabase, picked.map((l) => l.id));
        const check = canCombineLines(picked.map((l) => ({ ...l, already_ordered_qty: orderedMap[l.id] ?? 0 })));
        if (!check.ok) return NextResponse.json({ error: check.reason }, { status: 422 });
        combinedLines = picked.map((l) => ({
          id: l.id,
          item_name: l.item_name,
          quantity: Number(l.quantity),
          unit: l.unit as string,
          estimated_price: Number(l.estimated_price ?? 0),
          linked_asset_id: l.linked_asset_id as string,
        }));
        svc.billingCycle = cycleFromUnit(combinedLines[0].unit);
        svc.cycleCount = combinedLines[0].quantity;
        svc.unitCost = combinedPerCycleCost(picked);
        svc.linkedAssetId = combinedLines[0].linked_asset_id;
      } else {
        const line = parsed.data.pr_item_id
          ? prLines?.find((l) => l.id === parsed.data.pr_item_id)
          : prLines?.length === 1 ? prLines[0] : undefined;
        if (!line) {
          return NextResponse.json({
            error: parsed.data.pr_item_id
              ? "That line does not belong to this request"
              : "Choose which request line this order is for",
          }, { status: 422 });
        }
        const alreadyOrdered = (await computeOrderedQtyMap(supabase, [line.id]))[line.id] ?? 0;
        if (alreadyOrdered >= Number(line.quantity)) {
          return NextResponse.json({
            error: "This request line has already been ordered. Cancel the existing order first if it needs to be redone.",
          }, { status: 422 });
        }
        servicePrItemId = line.id;
        // A running contract's line holds only the cycles still to bill; the form must not
        // order more than was approved, whatever count it derived from the dates.
        if (openingCycles > 0) svc.cycleCount = Number(line.quantity);
      }
    }

    const totalAmount = svc.unitCost * svc.cycleCount;
    const svcGstRate = parsed.data.gst_rate ?? 0;
    // A combined PO's GST is the sum of its lines' GST, so the PO total always equals the lines.
    const combinedLineGst = (l: { quantity: number; estimated_price: number }) =>
      Math.round(l.quantity * l.estimated_price * svcGstRate) / 100;
    const svcGstAmount = combinedLines.length
      ? combinedLines.reduce((sum, l) => sum + combinedLineGst(l), 0)
      : Math.round(totalAmount * svcGstRate) / 100;
    const totalWithGst = totalAmount + svcGstAmount;

    // Advance cannot exceed PO total (including GST)
    if (parsed.data.advance_amount && parsed.data.advance_amount > totalWithGst) {
      return NextResponse.json({
        error: `Advance amount (₹${parsed.data.advance_amount.toLocaleString("en-IN")}) cannot exceed PO total (₹${totalWithGst.toLocaleString("en-IN")})`
      }, { status: 422 });
    }

    const hasAdvance = !!parsed.data.advance_amount;
    // Compute initial amc_status if AMC dates were provided
    const amcStart = parsed.data.amc_start_date ?? null;
    const amcEnd = parsed.data.amc_end_date ?? null;
    const amcVisitsCovered = parsed.data.amc_visits_covered ?? null;
    let amcStatus = "inactive";
    if (amcStart) {
      const today = new Date();
      const start = new Date(amcStart);
      if (today >= start) {
        if (amcEnd && today > new Date(amcEnd)) {
          amcStatus = "expired";
        } else if (amcEnd) {
          const daysLeft = Math.floor((new Date(amcEnd).getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
          amcStatus = daysLeft <= 60 ? "expiring" : "active";
        } else {
          amcStatus = "active";
        }
      }
    }

    if (parsed.data.pr_id) {
      const accountProblem = await requestAccountVendorProblem(supabase, parsed.data.pr_id, parsed.data.vendor_id);
      if (accountProblem) return NextResponse.json({ error: accountProblem }, { status: 422 });
    }

    const { data: po, error: poError } = await supabase
      .from("purchase_orders")
      .insert({
        po_type: "service",
        company_id: servicePoCompanyId,
        // Link back to the originating AMC MR if this PO was created from one
        pr_id: parsed.data.pr_id ?? null,
        vendor_id: parsed.data.vendor_id,
        location_id: parsed.data.location_id ?? null,
        service_start_date: parsed.data.service_start_date,
        billing_cycle: svc.billingCycle,
        cycle_count: svc.cycleCount,
        unit_cost_per_cycle: svc.unitCost,
        notes: parsed.data.notes ?? null,
        payment_terms: parsed.data.payment_terms ?? null,
        terms_and_conditions: parsed.data.terms_and_conditions ?? null,
        ordered_by: dbUser.id,
        total_ordered_amount: totalAmount,
        total_gst_amount: svcGstAmount,
        total_amount_with_gst: totalAmount + svcGstAmount,
        // An AMC is a standing contract, not goods to order: nothing is placed with the vendor, and the
        // PO has to be "ordered" before service reports and invoices can be logged against it.
        status: fromAmcRequest || amcStart ? "ordered" : "pending",
        advance_amount: parsed.data.advance_amount ?? null,
        advance_payment_mode: parsed.data.advance_payment_mode ?? null,
        advance_payment_reference: parsed.data.advance_payment_reference ?? null,
        advance_notes: parsed.data.advance_notes ?? null,
        // AMC fields
        amc_start_date: amcStart,
        amc_end_date: amcEnd,
        amc_visits_covered: amcVisitsCovered,
        // Visits already done before the contract was entered here, if any.
        amc_visits_used: openingVisits,
        opening_cycles: openingCycles,
        opening_visits: openingVisits,
        amc_contact_name: parsed.data.amc_contact_name ?? null,
        amc_helpline_number: parsed.data.amc_helpline_number ?? null,
        amc_contact_email: parsed.data.amc_contact_email ?? null,
        amc_status: amcStatus,
        // A combined PO holds its first asset here; every asset is on its own PO line.
        linked_asset_id: svc.linkedAssetId,
        amc_coverage_type: parsed.data.amc_coverage_type ?? null,
        amc_escalation_name: parsed.data.amc_escalation_name ?? null,
        amc_escalation_phone: parsed.data.amc_escalation_phone ?? null,
        amc_escalation2_name: parsed.data.amc_escalation2_name ?? null,
        amc_escalation2_phone: parsed.data.amc_escalation2_phone ?? null,
        advance_status: hasAdvance ? "pending" : "not_required",
        advance_approval_status: hasAdvance ? "pending_review" : null,
      })
      .select("id, po_number")
      .single();

    if (poError) return NextResponse.json({ error: poError.message }, { status: 500 });

    // Line items: one representative line for a single-asset service, or one line per
    // asset for a combined PO. Each carries its asset and (when ordered from a request) its request line.
    const unitMap: Record<string, string> = { monthly: "month", quarterly: "quarter", half_yearly: "half_year", yearly: "year" };
    const serviceLines = combinedLines.length
      ? combinedLines.map((l) => ({
          po_id: po.id,
          pr_item_id: l.id,
          item_id: null,
          item_name: l.item_name,
          quantity_ordered: l.quantity,
          quantity_received: 0,
          unit: unitMap[svc.billingCycle],
          unit_price: l.estimated_price,
          total_amount: l.quantity * l.estimated_price,
          gst_rate: svcGstRate,
          gst_amount: combinedLineGst(l),
          linked_asset_id: l.linked_asset_id,
        }))
      : [{
          po_id: po.id,
          pr_item_id: servicePrItemId,
          item_id: parsed.data.item_id ?? null,
          item_name: parsed.data.service_item_name,
          quantity_ordered: svc.cycleCount,
          quantity_received: 0,
          unit: unitMap[svc.billingCycle],
          unit_price: svc.unitCost,
          total_amount: totalAmount,
          gst_rate: svcGstRate,
          gst_amount: svcGstAmount,
          linked_asset_id: svc.linkedAssetId,
        }];
    const { error: serviceItemsError } = await supabase.from("purchase_order_items").insert(serviceLines);
    if (serviceItemsError) {
      // A service PO with no lines is unusable and would invite a duplicate on retry.
      await supabase.from("purchase_orders").delete().eq("id", po.id);
      return NextResponse.json({ error: serviceItemsError.message }, { status: 500 });
    }

    await logAudit(supabase, {
      entityType: "purchase_order",
      entityId: po.id,
      action: "create",
      performedBy: dbUser.id,
      changes: {
        po_number: { old: null, new: po.po_number },
        po_type: { old: null, new: "service" },
        vendor_id: { old: null, new: parsed.data.vendor_id },
        total_ordered_amount: { old: null, new: totalAmount },
        billing_cycle: { old: null, new: svc.billingCycle },
        cycle_count: { old: null, new: svc.cycleCount },
        ...(combinedLines.length ? { combined_assets: { old: null, new: combinedLines.length } } : {}),
        ...(parsed.data.pr_id ? { pr_id: { old: null, new: parsed.data.pr_id } } : {}),
      },
    });

    // When the service PO was created from an AMC MR, bump the MR's status
    // forward (approved → po_created) the same way the goods flow does.
    if (parsed.data.pr_id) {
      await recalculatePrStatus(supabase, parsed.data.pr_id);
    }

    return NextResponse.json({ data: { id: po.id, po_number: po.po_number } }, { status: 201 });
  }

  // ── GOODS PO ───────────────────────────────────────────────────────────────
  const parsed = createGoodsPoSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const { items, ...poData } = parsed.data;

  // ── 1. Validate PR exists and is in an approvable state ──
  const { data: pr, error: prFetchError } = await supabase
    .from("purchase_requests")
    .select("id, status, company_id, department, expenditure_type, tolerance_percent, purchase_request_items(id, quantity, estimated_price)")
    .eq("id", parsed.data.pr_id)
    .single();

  if (prFetchError || !pr) {
    return NextResponse.json({ error: "Purchase request not found" }, { status: 404 });
  }
  if (await isPaidEarlierRequest(supabase, pr.id)) {
    return NextResponse.json({ error: "This is a record of a past payment, so there is nothing to order" }, { status: 422 });
  }

  // A goods PO has no billing cycles, service reports or one-invoice-per-cycle
  // rule, so an AMC ordered this way ends up with no way to log service
  // reports and invoices that pile up unlinked. Services go through the
  // service PO flow only.
  if (pr.department === "amc" || pr.expenditure_type === "amc") {
    return NextResponse.json({
      error: "AMC requests are ordered through a service PO, not a goods PO. Use Create service PO on the request.",
    }, { status: 422 });
  }
  const { data: goodsVendor } = await supabase
    .from("procurement_vendors")
    .select("name, is_service_provider")
    .eq("id", parsed.data.vendor_id)
    .single();
  if (goodsVendor?.is_service_provider) {
    return NextResponse.json({
      error: `${goodsVendor.name} is a service provider — order from them through a service PO, not a goods PO.`,
    }, { status: 422 });
  }
  const accountProblem = await requestAccountVendorProblem(supabase, pr.id, parsed.data.vendor_id);
  if (accountProblem) return NextResponse.json({ error: accountProblem }, { status: 422 });
  if (!["approved", "partially_ordered"].includes(pr.status)) {
    return NextResponse.json({
      error: "A Purchase Order can only be created from an approved or partially ordered Purchase Request"
    }, { status: 422 });
  }

  // ── 2. Validate item qty / price ceilings ──
  const prItemIds = items.filter(i => i.pr_item_id).map(i => i.pr_item_id!);
  const alreadyOrderedMap: Record<string, number> = {};

  if (prItemIds.length > 0) {
    const existingMap = await computeOrderedQtyMap(supabase, prItemIds);
    for (const [k, v] of Object.entries(existingMap)) {
      alreadyOrderedMap[k] = v;
    }
  }

  const prItemMap = Object.fromEntries(
    ((pr.purchase_request_items ?? []) as Array<{ id: string; quantity: number; estimated_price?: number }>)
      .map(i => [i.id, i])
  );

  for (const item of items) {
    if (!item.pr_item_id) continue;
    const prItem = prItemMap[item.pr_item_id];
    if (!prItem) continue;

    const remaining = Number(prItem.quantity) - (alreadyOrderedMap[item.pr_item_id] ?? 0);

    if (item.quantity_ordered > remaining) {
      return NextResponse.json({
        error: `"${item.item_name}": ordered quantity (${item.quantity_ordered}) exceeds remaining approved quantity (${remaining})`
      }, { status: 422 });
    }

    if (prItem.estimated_price && item.unit_price != null && item.unit_price > Number(prItem.estimated_price)) {
      return NextResponse.json({
        error: `"${item.item_name}": unit price exceeds approved estimated price (Rs. ${prItem.estimated_price})`
      }, { status: 422 });
    }
  }

  // ── 3. Compute total and generate PO number ──
  const totalOrderedAmount = items.reduce((sum, item) => {
    return sum + item.quantity_ordered * (item.unit_price ?? 0);
  }, 0);

  const totalGstAmount = items.reduce((sum, item) => {
    const base = item.quantity_ordered * (item.unit_price ?? 0);
    return sum + Math.round(base * (item.gst_rate ?? 0)) / 100;
  }, 0);

  // po_number is trigger-assigned, company-scoped via pr.company_id below —
  // see 00541_procurement_number_counters.sql.

  // ── 4. Validate advance amount ≤ PO total ──
  const goodsTotalWithGst = totalOrderedAmount + totalGstAmount;
  if (parsed.data.advance_amount && parsed.data.advance_amount > goodsTotalWithGst) {
    return NextResponse.json({
      error: `Advance amount (₹${parsed.data.advance_amount.toLocaleString("en-IN")}) cannot exceed PO total (₹${goodsTotalWithGst.toLocaleString("en-IN")})`
    }, { status: 422 });
  }

  // ── 5. Insert purchase order ──
  const hasAdvance = !!parsed.data.advance_amount;
  const { data: po, error: poError } = await supabase
    .from("purchase_orders")
    .insert({
      po_type: "goods",
      // Inherited from the approved request; never set at PO time.
      tolerance_percent: Number(pr.tolerance_percent ?? 0),
      company_id: pr.company_id,
      pr_id: poData.pr_id,
      vendor_id: poData.vendor_id,
      location_id: poData.location_id ?? null,
      expected_delivery_date: poData.expected_delivery_date ?? null,
      notes: poData.notes ?? null,
      payment_terms: poData.payment_terms ?? null,
      terms_and_conditions: poData.terms_and_conditions ?? null,
      ordered_by: dbUser.id,
      total_ordered_amount: totalOrderedAmount,
      total_gst_amount: totalGstAmount,
      total_amount_with_gst: totalOrderedAmount + totalGstAmount,
      status: "pending",
      advance_amount: parsed.data.advance_amount ?? null,
      advance_payment_mode: parsed.data.advance_payment_mode ?? null,
      advance_payment_reference: parsed.data.advance_payment_reference ?? null,
      advance_notes: parsed.data.advance_notes ?? null,
      advance_status: hasAdvance ? "pending" : "not_required",
      advance_approval_status: hasAdvance ? "pending_review" : null,
    })
    .select("id, po_number")
    .single();

  if (poError) return NextResponse.json({ error: poError.message }, { status: 500 });

  // ── 5. Batch insert line items ──
  const lineItems = items.map((item) => {
    const baseAmount = item.unit_price ? item.quantity_ordered * item.unit_price : 0;
    const gstRate = item.gst_rate ?? 0;
    const gstAmount = Math.round(baseAmount * gstRate) / 100;
    return {
      po_id: po.id,
      pr_item_id: item.pr_item_id ?? null,
      item_id: item.item_id ?? null,
      item_name: item.item_name,
      quantity_ordered: item.quantity_ordered,
      quantity_received: 0,
      unit: item.unit,
      unit_price: item.unit_price ?? null,
      total_amount: item.unit_price ? item.quantity_ordered * item.unit_price : null,
      gst_rate: gstRate,
      gst_amount: gstAmount,
      notes: item.notes ?? null,
    };
  });

  const { error: itemsError } = await supabase.from("purchase_order_items").insert(lineItems);
  if (itemsError) return NextResponse.json({ error: itemsError.message }, { status: 500 });

  // ── 6. Recalculate PR status (approved / partially_ordered / po_created) ──
  await recalculatePrStatus(supabase, poData.pr_id);

  // ── 7. Audit log ──
  await logAudit(supabase, {
    entityType: "purchase_order",
    entityId: po.id,
    action: "create",
    performedBy: dbUser.id,
    changes: {
      po_number: { old: null, new: po.po_number },
      pr_id: { old: null, new: poData.pr_id },
      vendor_id: { old: null, new: poData.vendor_id },
      total_ordered_amount: { old: null, new: totalOrderedAmount },
      item_count: { old: null, new: items.length },
    },
  });

  return NextResponse.json({ data: { id: po.id, po_number: po.po_number } }, { status: 201 });
}
