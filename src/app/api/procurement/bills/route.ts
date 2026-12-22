import { maxCycleCost } from "@/lib/procurement/amc-schedule";
import { invoiceCheckRecordSchema } from "@/lib/procurement/invoice-check";
import { chainLockedResponse } from "@/lib/procurement/chain-lock";
import { DEAD_BILL_STATUSES_FILTER, isDeadBillStatus } from "@/lib/constants";
import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { sendPushToProcurementRoles } from "@/lib/push";
import { z } from "zod";
import { queryEntityDef } from "@/lib/queries/registry";
import { canSeeQuery } from "@/lib/queries/audience";
import { summarizeBillsByMonth } from "@/lib/bills-monthly-summary";
import { applyBillFilters, resolveFreeTextIds } from "@/lib/bills-query";
import { createVendorBill, type ToleranceFacts } from "@/lib/vendor-bills";
import { clampTolerancePercent, evaluateInvoiceTolerance } from "@/lib/procurement/price-tolerance";
import { tryAutoApproveBill } from "@/lib/procurement/recurring-bill-rules-server";
import { HELD_NOTE_PREFIX, MIN_ACCOUNT_KEY_LENGTH, normaliseAccountNumber } from "@/lib/procurement/billing-accounts";
import { poSkipsDelivery } from "@/lib/procurement/recurring-bill-po";
import { linkBillToAccount, loadBillingAccounts, loadRequestAccount } from "@/lib/procurement/billing-accounts-server";
import { tryAutoApproveAmcBill } from "@/lib/procurement/amc-bill-auto-approve";
import { decideElectricityContext, type ElectricityBillExtra, type RememberName } from "@/lib/electricity-bill-match";
import { findDuplicateVendorBill, loadElectricityFacts, rememberConnectionName } from "@/lib/electricity-bill-context-server";
import { newDeductionSchema } from "@/lib/procurement/bill-deductions";
import { addBillDeduction } from "@/lib/procurement/bill-deductions-server";

// Any 8-4-4-4-12 hex id, which is what Postgres accepts. Zod's strict .uuid() also demands an RFC version
// nibble, which would reject perfectly valid database ids (e.g. a hand-seeded location).
const idShaped = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Invalid id");

const createBillSchema = z.object({
  po_id: z.string().uuid().nullish(),
  // Required when there's no po_id — a bill can be created standalone (just
  // vendor_id + invoice_date + total_amount), so company can't always be
  // inherited via po_id -> purchase_orders.company_id. When po_id IS present,
  // this is cross-checked against the PO's own company_id below.
  company_id: z.string().uuid().nullish(),
  vendor_id: z.string().uuid(),
  invoice_number: z.string().nullish(),
  invoice_date: z.string().min(1, "Invoice date is required"),
  due_date: z.string().nullish(),
  total_amount: z.number().positive("Total amount must be greater than 0"),
  gst_amount: z.number().min(0).default(0),
  notes: z.string().nullish(),
  invoice_file_url: z.string().url().nullish(),
  invoice_check: invoiceCheckRecordSchema.nullish(),
  service_report_id: z.string().uuid().nullish(),
  replaces_bill_id: z.string().uuid().nullish(),
  // An approved task spend with no PO that this bill pays.
  task_spend_pr_id: z.string().uuid().nullish(),
  // A breakdown the AMC does not cover: this is the vendor's separate repair bill for it.
  amc_event_id: z.string().uuid().nullish(),
  // Lets the uploader opt a specific AMC cycle back into manual review (e.g.
  // an amount or date that looks off) even though later cycles on an
  // approved AMC contract would otherwise auto-approve.
  amc_manual_review_requested: z.boolean().default(false),
  // Electricity-provider vendors only (ignored for every other vendor). The location is chosen by the
  // person recording the bill; the consumer number and printed name only help identify the connection.
  location_id: idShaped.nullish(),
  connection_id: idShaped.nullish(),
  consumer_number: z.string().max(60).nullish(),
  printed_name: z.string().max(120).nullish(),
  // The bill prints an identifier that belongs to a different location than the one chosen, and the person confirmed.
  acknowledge_mismatch: z.boolean().default(false),
  // Required when the invoice falls outside the PO's price tolerance.
  tolerance_exception_reason: z.string().trim().max(500).optional().nullable(),
  // Discounts / credit notes / damage the uploader is claiming against this bill (proof already uploaded).
  deductions: z.array(newDeductionSchema).max(10).default([]),
  // Teach the connection this wording so the next bill carrying it is recognised by itself.
  remember_name: z.boolean().default(false),
  // Which of the vendor's accounts this bill is for (or one to add), and the account-like
  // numbers read off the uploaded invoice. Both only matter for auto-approval.
  billing_account_id: idShaped.nullish(),
  new_account: z.object({
    account_number: z.string().trim().min(4).max(60),
    label: z.string().trim().min(1).max(80),
  }).nullish(),
  invoice_account_numbers: z.array(z.string().max(60)).max(20).default([]),
}).refine(
  (d) => (d.gst_amount ?? 0) <= Math.round(d.total_amount * 0.28 * 100) / 100,
  {
    message: "GST amount exceeds the maximum allowed (28% of invoice base). Please verify the invoice.",
    path: ["gst_amount"],
  },
).refine(
  (d) => !!d.po_id || !!d.company_id,
  { message: "Select which company this bill is for", path: ["company_id"] }
);


export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  const { searchParams } = new URL(request.url);
  const page = Math.max(1, parseInt(searchParams.get("page") || "1"));
  const limit = Math.min(100, Math.max(1, parseInt(searchParams.get("limit") || "25")));
  const offset = (page - 1) * limit;
  const includeTotals = searchParams.get("include_totals") === "true";
  const includeMonthly = searchParams.get("include_monthly") === "true";

  // Resolve free-text → vendor + PO ids first so both queries share the result
  const { vendorIds, poIds } = await resolveFreeTextIds(supabase, searchParams.get("q"));

  let query = supabase
    .from("vendor_bills")
    .select(
      `*, procurement_vendors(id, name, contact_email, gstin),
       purchase_orders(id, po_number, po_type, status, amc_terminated_at, amc_termination_reason, expected_delivery_date, purchase_requests(department, expenditure_type)),
       companies(id, name, brand_name),
       approver:users!vendor_bills_approved_by_fkey(id, full_name),
       vendor_bill_payments(id, payment_reference, reversed_at)`,
      { count: "exact" }
    )
    // Scoped to one vendor the page groups rows by invoice month, so rows
    // must arrive in invoice-date order or a month would be split across the list.
    .order(searchParams.get("vendor_id") ? "invoice_date" : "created_at", { ascending: false })
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query = applyBillFilters(query as any, searchParams, { vendorIdsFromQ: vendorIds, poIdsFromQ: poIds }) as typeof query;

  const { data, error, count } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Aggregate totals over the filtered result set
  let totals = null;
  if (includeTotals) {
    let totalsQuery = supabase
      .from("vendor_bills")
      .select("total_amount, amount_paid, due_date, payment_status")
      .neq("approval_status", "withdrawn");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    totalsQuery = applyBillFilters(totalsQuery as any, searchParams, { vendorIdsFromQ: vendorIds, poIdsFromQ: poIds }) as typeof totalsQuery;

    const { data: allBills } = await totalsQuery;
    const todayStr = new Date().toISOString().split("T")[0];
    totals = {
      totalPayable: allBills?.reduce((s, b) => s + Number(b.total_amount), 0) ?? 0,
      totalPaid: allBills?.reduce((s, b) => s + Number(b.amount_paid), 0) ?? 0,
      overdueCount: allBills?.filter(
        (b) => b.due_date && b.due_date < todayStr && b.payment_status !== "paid"
      ).length ?? 0,
    };
  }

  // Month-by-month rollup over the whole filtered set (not just this page).
  let monthly = null;
  if (includeMonthly) {
    let monthlyQuery = supabase
      .from("vendor_bills")
      .select("id, invoice_date, total_amount, payment_status, approval_status")
      .range(0, 4999);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    monthlyQuery = applyBillFilters(monthlyQuery as any, searchParams, { vendorIdsFromQ: vendorIds, poIdsFromQ: poIds }) as typeof monthlyQuery;
    const { data: monthlyBills, error: monthlyError } = await monthlyQuery;
    if (monthlyError) return NextResponse.json({ error: monthlyError.message }, { status: 500 });

    // Open queries raised on these bills, limited to the ones this viewer may
    // read (visibility follows the entity — see canSeeQuery).
    const openQueriesByBill = new Map<string, number>();
    const def = queryEntityDef("vendor_bill");
    if (def && monthlyBills?.length) {
      const billIds = new Set(monthlyBills.map((b) => b.id));
      const { data: openQueries, error: queriesError } = await createAdminClient()
        .from("queries")
        .select("entity_id, created_by")
        .eq("entity_type", "vendor_bill")
        .eq("status", "open");
      if (queriesError) return NextResponse.json({ error: queriesError.message }, { status: 500 });
      for (const q of openQueries ?? []) {
        if (!billIds.has(q.entity_id)) continue;
        if (!canSeeQuery(def, { id: dbUser.id, role: dbUser.role }, q.created_by)) continue;
        openQueriesByBill.set(q.entity_id, (openQueriesByBill.get(q.entity_id) ?? 0) + 1);
      }
    }
    monthly = {
      ...summarizeBillsByMonth(monthlyBills ?? [], openQueriesByBill),
      openQueriesByBill: Object.fromEntries(openQueriesByBill),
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
    monthly,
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
  const parsed = createBillSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  // A new bill can't be added to a closed cycle — an admin must reopen it first.
  if (parsed.data.po_id) {
    const lockedChain = await chainLockedResponse(supabase, { poId: parsed.data.po_id });
    if (lockedChain) return lockedChain;
  }

  // A bill for a task spend: the request must be approved with no PO, and not a past payment.
  if (parsed.data.task_spend_pr_id) {
    if (parsed.data.po_id) {
      return NextResponse.json({ error: "A bill against a purchase order is linked through the order, not the task spend" }, { status: 400 });
    }
    const { data: spendPr } = await supabase
      .from("purchase_requests")
      .select("*")
      .eq("id", parsed.data.task_spend_pr_id)
      .maybeSingle();
    if (!spendPr || !spendPr.facility_issue_id) {
      return NextResponse.json({ error: "That is not a task spend" }, { status: 400 });
    }
    if (spendPr.status !== "approved" || spendPr.spend_po_required !== false || spendPr.spend_paid_on) {
      return NextResponse.json({ error: "Only an approved task spend with no purchase order can take a bill directly" }, { status: 400 });
    }
    // Not both a bill and a petty cash expense for the same money (errors before migration 00807: none exist then).
    const { data: pettyLinked } = await createAdminClient()
      .from("petty_cash_entries")
      .select("id, status, withdrawn_at")
      .eq("task_spend_pr_id", parsed.data.task_spend_pr_id);
    if ((pettyLinked ?? []).some((e) => e.status !== "rejected" && !e.withdrawn_at)) {
      return NextResponse.json({ error: "This spend is already being paid from petty cash. Withdraw or reject that expense first" }, { status: 400 });
    }
  }

  // A repair bill: a standalone bill for a breakdown the contract does not cover. It carries no
  // service report and sits outside the contract's cycle cap and per-cycle ceiling.
  let repairCompanyId: string | null = null;
  if (parsed.data.amc_event_id) {
    if (parsed.data.po_id || parsed.data.task_spend_pr_id || parsed.data.service_report_id) {
      return NextResponse.json({ error: "A repair bill is not tied to the order, a service report or a task spend" }, { status: 400 });
    }
    const { data: ev } = await supabase
      .from("amc_service_events")
      .select("id, event_type, cover_status, voided_at, purchase_orders(vendor_id, company_id)")
      .eq("id", parsed.data.amc_event_id)
      .maybeSingle();
    const evPo = ev?.purchase_orders as unknown as { vendor_id: string; company_id: string } | null;
    if (!ev || !evPo || ev.event_type !== "breakdown" || ev.voided_at) {
      return NextResponse.json({ error: "That is not a live breakdown" }, { status: 400 });
    }
    if (ev.cover_status !== "not_covered") {
      return NextResponse.json({ error: "Only a breakdown the AMC does not cover can take a repair bill" }, { status: 422 });
    }
    if (evPo.vendor_id !== parsed.data.vendor_id) {
      return NextResponse.json({ error: "A repair bill must come from the contract's vendor" }, { status: 422 });
    }
    const { data: existing } = await supabase
      .from("vendor_bills")
      .select("id, approval_status")
      .eq("amc_event_id", parsed.data.amc_event_id);
    if ((existing ?? []).some((x) => !isDeadBillStatus(x.approval_status))) {
      return NextResponse.json({ error: "This breakdown already has a repair bill" }, { status: 409 });
    }
    repairCompanyId = evPo.company_id;
  }

  // ── PO validation ──────────────────────────────────────────────────────────
  let poTotalAmount: number | null = null;
  let toleranceFacts: ToleranceFacts | null = null;
  // Price tolerance (goods POs only): how far past the PO value / received value
  // the invoice may go before it needs a special approval. 0 = firm price.
  let tolerancePercent = 0;
  let allGoodsReceived = true;
  let poSkipsDeliveryForBill = false;
  let priorInvoiced = 0;
  let toleranceBase: number | null = null;
  // Company: inherited from the PO when one is linked (cross-checked against
  // any company_id the client also sent), otherwise taken directly from the
  // request — enforced by the schema refine() above.
  let billCompanyId = repairCompanyId ?? parsed.data.company_id ?? null;
  if (parsed.data.po_id) {
    const { data: po } = await supabase
      .from("purchase_orders")
      .select("id, company_id, po_type, total_ordered_amount, status, unit_cost_per_cycle, previous_unit_cost_per_cycle, cycle_count, advance_status, advance_amount, tolerance_percent")
      .eq("id", parsed.data.po_id)
      .single();

    if (!po) {
      return NextResponse.json({ error: "Linked purchase order not found" }, { status: 404 });
    }
    if (["cancelled"].includes(po.status)) {
      return NextResponse.json({ error: "Cannot create an invoice for a cancelled purchase order" }, { status: 422 });
    }
    if (parsed.data.company_id && parsed.data.company_id !== po.company_id) {
      return NextResponse.json({ error: "Company does not match the linked purchase order" }, { status: 422 });
    }
    billCompanyId = po.company_id;

    poTotalAmount = Number(po.total_ordered_amount);
    if (po.po_type !== "service") tolerancePercent = clampTolerancePercent(po.tolerance_percent);

    const skipsDelivery = poSkipsDelivery({
      poType: po.po_type,
      requestBillingAccountId: (await loadRequestAccount(supabase, parsed.data.po_id))?.id,
    });

    poSkipsDeliveryForBill = skipsDelivery;

    // Invoice file is mandatory when linked to a PO
    if (!parsed.data.invoice_file_url) {
      return NextResponse.json({ error: "Invoice file upload is required when linking to a purchase order" }, { status: 422 });
    }

    if (po.po_type === "service") {
      // ── Service PO: must have a service_report_id ─────────────────────────
      if (!parsed.data.service_report_id) {
        return NextResponse.json({ error: "A service report must be selected before uploading an invoice" }, { status: 422 });
      }
      // Validate service report belongs to this PO
      const { data: sr } = await supabase
        .from("po_service_reports")
        .select("id")
        .eq("id", parsed.data.service_report_id)
        .eq("po_id", parsed.data.po_id)
        .single();
      if (!sr) {
        return NextResponse.json({ error: "Service report not found for this purchase order" }, { status: 404 });
      }
      // Ensure no existing bill is linked to this service report
      const { count: existingBillCount } = await supabase
        .from("vendor_bills")
        .select("*", { count: "exact", head: true })
        .eq("service_report_id", parsed.data.service_report_id)
        .not("approval_status", "in", DEAD_BILL_STATUSES_FILTER);
      if (existingBillCount && existingBillCount > 0) {
        return NextResponse.json({ error: "An invoice has already been uploaded for this service report cycle" }, { status: 422 });
      }

      // A contract is only worth cycle_count x unit_cost_per_cycle in total, so it
      // cannot carry more invoices than it has cycles. Without this, a 12-month AMC
      // accepts a 13th monthly invoice — each one individually under the per-cycle
      // ceiling, but together exceeding the PO. Cancelled bills free their cycle back up.
      const cycleCap = Number(po.cycle_count ?? 0);
      if (cycleCap > 0) {
        const { count: liveBillCount } = await supabase
          .from("vendor_bills")
          .select("*", { count: "exact", head: true })
          .eq("po_id", parsed.data.po_id)
          .not("approval_status", "in", DEAD_BILL_STATUSES_FILTER);
        if ((liveBillCount ?? 0) >= cycleCap) {
          return NextResponse.json({
            error: `All ${cycleCap} billing cycle${cycleCap > 1 ? "s" : ""} on this purchase order have already been invoiced. Raise a new PO to bill beyond the contract term.`,
          }, { status: 422 });
        }
      }
    } else if (skipsDelivery) {
      // ── Recurring-bill PO: the bill is the proof of supply, no delivery step ──
      if (po.status === "pending") {
        return NextResponse.json({ error: "Mark the purchase order as ordered before uploading its invoice" }, { status: 422 });
      }
    } else {
      // ── Goods PO: must have a delivery receipt ────────────────────────────
      const { data: deliveryReceipts } = await supabase
        .from("po_delivery_receipts")
        .select("po_delivery_receipt_items(po_item_id, qty_received)")
        .eq("po_id", parsed.data.po_id)
        .is("reversed_at", null);
      if (!deliveryReceipts || deliveryReceipts.length === 0) {
        return NextResponse.json({ error: "A delivery must be recorded before uploading a vendor invoice" }, { status: 422 });
      }

      // Calculate proportionate received value for shortfall detection
      const { data: poItems } = await supabase
        .from("purchase_order_items")
        .select("id, unit_price")
        .eq("po_id", parsed.data.po_id);

      const priceMap: Record<string, number> = {};
      for (const item of poItems ?? []) {
        priceMap[item.id] = Number(item.unit_price ?? 0);
      }

      let receivedValue = 0;
      for (const receipt of deliveryReceipts) {
        for (const ri of receipt.po_delivery_receipt_items ?? []) {
          receivedValue += (priceMap[ri.po_item_id] ?? 0) * Number(ri.qty_received);
        }
      }

      // If there is a shortfall, cap invoice at the received value (not the full PO value)
      if (receivedValue < (poTotalAmount ?? 0)) {
        allGoodsReceived = false;
        if (tolerancePercent === 0 && parsed.data.total_amount > receivedValue) {
          return NextResponse.json({
            error: `Invoice amount (₹${parsed.data.total_amount.toLocaleString("en-IN")}) exceeds the proportionate value of goods received (₹${receivedValue.toLocaleString("en-IN")}). Only goods worth ₹${receivedValue.toLocaleString("en-IN")} have been received against the PO value of ₹${(poTotalAmount ?? 0).toLocaleString("en-IN")}.`,
          }, { status: 422 });
        }
        // Override poTotalAmount so the generic ceiling check below does not fire on the full PO value
        poTotalAmount = receivedValue;
      }
    }

    // Amount must not exceed ceiling (per cycle for service POs, full PO value for goods)
    const ceiling = po.po_type === "service" && po.unit_cost_per_cycle
      ? maxCycleCost(po)
      : poTotalAmount;
    if (tolerancePercent === 0 && ceiling !== null && ceiling > 0 && parsed.data.total_amount > ceiling) {
      return NextResponse.json({
        error: `Invoice amount (₹${parsed.data.total_amount.toLocaleString("en-IN")}) cannot exceed the ${po.po_type === "service" ? "cycle cost" : "PO value"} (₹${ceiling.toLocaleString("en-IN")})`,
      }, { status: 422 });
    }

    // Goods POs: the per-bill ceiling above stops one oversized invoice, but not
    // several that together exceed the PO — which is how a duplicate upload slips
    // through. Rejected bills free their value back up, and so does the bill this
    // one replaces.
    if (po.po_type !== "service" && ceiling !== null && ceiling > 0) {
      const { data: liveBills } = await supabase
        .from("vendor_bills")
        .select("id, total_amount, bill_number")
        .eq("po_id", parsed.data.po_id)
        .not("approval_status", "in", DEAD_BILL_STATUSES_FILTER);
      const invoiced = (liveBills ?? [])
        .filter((b) => b.id !== parsed.data.replaces_bill_id)
        .reduce((sum, b) => sum + Number(b.total_amount), 0);
      priorInvoiced = invoiced;
      toleranceBase = ceiling;
      if (tolerancePercent === 0 && invoiced + parsed.data.total_amount > ceiling + 0.01) {
        const remaining = Math.max(0, ceiling - invoiced);
        return NextResponse.json({
          error: `This PO already has ₹${invoiced.toLocaleString("en-IN")} invoiced of ₹${ceiling.toLocaleString("en-IN")} (${(liveBills ?? []).map((b) => b.bill_number).join(", ")}). Only ₹${remaining.toLocaleString("en-IN")} is left to invoice — if this is a corrected invoice, edit the rejected one instead.`,
        }, { status: 422 });
      }
    }

    // A flexible PO lets the invoice drift past the PO value; outside the band it is
    // flagged (not blocked) and needs a reason now and an admin acknowledgement at approval.
    if (tolerancePercent > 0 && toleranceBase !== null) {
      const outcome = evaluateInvoiceTolerance({
        invoiceTotal: parsed.data.total_amount,
        base: toleranceBase,
        tolerancePercent,
        priorInvoiced,
        fullyReceived: allGoodsReceived,
      });
      if (outcome.kind !== "ok") {
        toleranceFacts = {
          variance_amount: outcome.varianceAmount,
          variance_percent: outcome.variancePercent,
          out_of_tolerance: outcome.kind === "exception",
          tolerance_exception_reason: null,
        };
        if (outcome.kind === "exception") {
          const reason = parsed.data.tolerance_exception_reason?.trim();
          if (!reason) {
            const range = `₹${(toleranceBase * (1 - tolerancePercent / 100)).toLocaleString("en-IN")} – ₹${(toleranceBase * (1 + tolerancePercent / 100)).toLocaleString("en-IN")}`;
            return NextResponse.json({
              error: `Invoiced total on this PO would be ${Math.abs(outcome.variancePercent)}% ${outcome.direction === "above" ? "above" : "below"} the PO value, outside the ±${tolerancePercent}% allowance (${range}). Add a reason so an admin can review it.`,
              code: "TOLERANCE_REASON_REQUIRED",
            }, { status: 422 });
          }
          toleranceFacts.tolerance_exception_reason = reason;
        }
      }
    }

    // A processed advance is no longer credited here. Accounts apply it to the bill once it is
    // approved (POST /api/procurement/bills/[id]/apply-advance), so it is counted once and has a payment line.
  }

  // ── Hard-block exact duplicate invoices ───────────────────────────────────
  // Same vendor + same invoice number on any non-rejected bill = duplicate.
  // Rejected bills are excluded so a re-submission after rejection is allowed.
  if (parsed.data.invoice_number?.trim()) {
    const { data: dupRows } = await supabase
      .from("vendor_bills")
      .select("bill_number, approval_status, purchase_orders(po_number, amc_terminated_at)")
      .eq("vendor_id", parsed.data.vendor_id)
      .eq("invoice_number", parsed.data.invoice_number.trim())
      .not("approval_status", "in", DEAD_BILL_STATUSES_FILTER)
      .limit(1);

    if (dupRows && dupRows.length > 0) {
      const d = dupRows[0] as unknown as { bill_number: string; approval_status: string; purchase_orders: { po_number: string; amc_terminated_at: string | null } | { po_number: string; amc_terminated_at: string | null }[] | null };
      const po = Array.isArray(d.purchase_orders) ? d.purchase_orders[0] : d.purchase_orders;
      const where = po ? ` on ${po.po_number}${po.amc_terminated_at ? " (a terminated AMC)" : ""}` : "";
      return NextResponse.json(
        { error: `Invoice number "${parsed.data.invoice_number.trim()}" already exists for this vendor: ${d.bill_number}${where}, ${d.approval_status}. Open that bill and withdraw it if it was raised in error.` },
        { status: 409 }
      );
    }
  }

  // ── Electricity-provider vendors: tie a standalone bill to a location ─────
  // For any other vendor (or a PO-linked bill) this changes nothing and stores nothing extra.
  let electricityExtra: ElectricityBillExtra | null = null;
  let rememberName: RememberName = null;
  {
    const admin = createAdminClient();
    let decision;
    try {
      const facts = await loadElectricityFacts(admin, {
        vendorId: parsed.data.vendor_id,
        hasPo: !!parsed.data.po_id,
        billCompanyId,
        locationId: parsed.data.location_id ?? null,
      });
      decision = decideElectricityContext(
        {
          location_id: parsed.data.location_id ?? null,
          connection_id: parsed.data.connection_id ?? null,
          consumer_number: parsed.data.consumer_number ?? null,
          printed_name: parsed.data.printed_name ?? null,
          acknowledge_mismatch: parsed.data.acknowledge_mismatch,
          remember_name: parsed.data.remember_name,
        },
        facts
      );
      if (decision.ok && decision.extra) {
        // The exact-match guard above is case-sensitive; electricity bills are re-keyed from paper in
        // varying punctuation, so also catch "EB/09/2026/00418" vs "eb-09-2026-00418".
        const dup = await findDuplicateVendorBill(admin, parsed.data.vendor_id, parsed.data.invoice_number);
        if (dup) {
          return NextResponse.json(
            { error: `A bill with number "${dup.invoice_number}" already exists for this vendor (${dup.bill_number}, ${dup.approval_status}). Open it instead of recording it again.` },
            { status: 409 }
          );
        }
      }
    } catch (err) {
      console.error("[bills] electricity context failed:", err instanceof Error ? err.message : "unknown error");
      return NextResponse.json({ error: "Could not check the electricity details for this bill" }, { status: 500 });
    }
    if (!decision.ok) return NextResponse.json({ error: decision.error, code: decision.code }, { status: decision.status });
    electricityExtra = decision.extra;
    rememberName = decision.rememberName;
  }

  // ── Vendor account ────────────────────────────────────────────────────────
  // An account named on the material request wins over whatever the uploader sent.
  const requestAccount = parsed.data.po_id ? await loadRequestAccount(supabase, parsed.data.po_id) : null;
  const orderAccountId = requestAccount?.vendor_id === parsed.data.vendor_id ? requestAccount.id : null;
  if (!orderAccountId && parsed.data.billing_account_id) {
    const accounts = await loadBillingAccounts(supabase, parsed.data.vendor_id);
    if (!accounts.some((a) => a.id === parsed.data.billing_account_id)) {
      return NextResponse.json({ error: "That account does not belong to this vendor" }, { status: 400 });
    }
  }
  if (!orderAccountId && parsed.data.new_account && normaliseAccountNumber(parsed.data.new_account.account_number).length < MIN_ACCOUNT_KEY_LENGTH) {
    return NextResponse.json({ error: "Enter the account number as printed on the bill (at least 4 letters or digits)" }, { status: 400 });
  }

  // ── Create the bill (number generation, insert, PO status update, audit) ───
  // Signed-in users cannot write bills directly (migration 00789), so creating and
  // auto-approving use the service role. The checks above are the gate.
  const billWriter = createAdminClient();

  let bill: { id: string; bill_number: string };
  try {
    bill = await createVendorBill(billWriter, {
      company_id: billCompanyId!,
      po_id: parsed.data.po_id ?? null,
      vendor_id: parsed.data.vendor_id,
      invoice_number: parsed.data.invoice_number ?? null,
      invoice_date: parsed.data.invoice_date,
      due_date: parsed.data.due_date ?? null,
      total_amount: parsed.data.total_amount,
      gst_amount: parsed.data.gst_amount ?? 0,
      notes: parsed.data.notes ?? null,
      invoice_file_url: parsed.data.invoice_file_url ?? null,
      invoice_check: parsed.data.invoice_check ?? null,
      service_report_id: parsed.data.service_report_id ?? null,
      replaces_bill_id: parsed.data.replaces_bill_id ?? null,
      task_spend_pr_id: parsed.data.task_spend_pr_id ?? null,
      amc_event_id: parsed.data.amc_event_id ?? null,
      amount_paid: 0,
      payment_status: "unpaid",
      created_by: dbUser.id,
      ...(toleranceFacts ?? {}),
      ...(electricityExtra ?? {}),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to create bill";
    return NextResponse.json({ error: msg }, { status: 500 });
  }

  // A recurring-bill PO has no delivery step, so its lines count as received once billed.
  // Otherwise the invoiced PO would read as undelivered in reports and "Release unreceived items".
  if (parsed.data.po_id && poSkipsDeliveryForBill) {
    const { data: lines } = await billWriter.from("purchase_order_items").select("id, quantity_ordered").eq("po_id", parsed.data.po_id);
    for (const line of lines ?? []) {
      await billWriter.from("purchase_order_items").update({ quantity_received: line.quantity_ordered }).eq("id", line.id);
    }
  }

  // The account is added only once the bill exists, so a failed upload leaves nothing behind.
  const accountWarnings: string[] = [];
  let billingAccountId: string | null = null;
  if (!electricityExtra) {
    const linked = await linkBillToAccount(createAdminClient(), {
      billId: bill.id,
      vendorId: parsed.data.vendor_id,
      userId: dbUser.id,
      accountId: orderAccountId ?? parsed.data.billing_account_id ?? null,
      newAccount: orderAccountId ? null : parsed.data.new_account ?? null,
    });
    billingAccountId = linked.accountId;
    if (linked.warning) accountWarnings.push(linked.warning);
  }
  // A bill with no PO has no request to take a department from, so a recurring bill takes it
  // from its setup. Without this it reaches Accounts as "Unclassified".
  if (!parsed.data.po_id && billingAccountId) {
    const { data: setup } = await billWriter
      .from("procurement_recurring_bill_rules")
      .select("department")
      .eq("account_id", billingAccountId)
      .eq("status", "active")
      .maybeSingle();
    if (setup?.department) {
      const { error: tagError } = await billWriter
        .from("vendor_bills")
        .update({ manual_department: setup.department, manual_expenditure_type: "operational" })
        .eq("id", bill.id)
        .is("manual_department", null);
      if (tagError) console.error("[bills] saving the recurring department failed:", tagError.message);
    }
  }
  // A failed account save must not let a vendor-wide rule wave the bill through.
  const accountFailed = accountWarnings.length > 0;

  // Deductions claimed with the bill. Added before the auto-approval check so a bill that
  // carries a claim always waits for a person, never waved through by a rule. A failed claim
  // never undoes the bill; the uploader is told to add it from the bill page.
  const deductionWarnings: string[] = [];
  let deductionsClaimed = 0;
  for (const d of parsed.data.deductions) {
    const r = await addBillDeduction(createAdminClient(), { billId: bill.id, userId: dbUser.id, input: d, notify: false });
    if (r.ok) deductionsClaimed += 1;
    else deductionWarnings.push(`A deduction of ₹${d.claimed_amount.toLocaleString("en-IN")} was not saved: ${r.error} Add it again from the bill page.`);
  }

  // If a recurring bill rule covers this bill, see if it clears the
  // guardrails to skip manual approval entirely.
  // An out-of-tolerance bill always waits for a human; no rule may wave it through.
  const needsHumanReview = !!toleranceFacts?.out_of_tolerance || deductionsClaimed > 0;
  let autoApproval: { autoApproved: boolean; note?: string } = { autoApproved: false };
  if (!needsHumanReview && !accountFailed) {
    autoApproval = await tryAutoApproveBill(billWriter, bill.id, parsed.data.vendor_id, {
      accountId: billingAccountId,
      invoiceAccountNumbers: parsed.data.invoice_account_numbers,
    });
  }
  let autoApprovalSource: "recurring_rule" | "amc_cycle" | null = autoApproval.autoApproved ? "recurring_rule" : null;

  // Otherwise, for a service PO that's an AMC contract, a later cycle's
  // invoice can skip approval once the contract's first invoice has already
  // been through one manual approval — see tryAutoApproveAmcBill for why.
  if (!autoApproval.autoApproved && parsed.data.po_id && !needsHumanReview) {
    // Keep the account rule's reason when the AMC check does not approve either.
    const ruleNote = autoApproval.note;
    autoApproval = await tryAutoApproveAmcBill(
      billWriter, bill.id, parsed.data.po_id, parsed.data.amc_manual_review_requested
    );
    if (autoApproval.autoApproved) autoApprovalSource = "amc_cycle";
    else if (!autoApproval.note && ruleNote) autoApproval = { ...autoApproval, note: ruleNote };
  }

  // Keep the reason a bill was held, and tell the uploader when the approved one will be paid.
  let heldReason: string | null = null;
  if (!autoApproval.autoApproved) {
    if (toleranceFacts?.out_of_tolerance) heldReason = "The amount is outside the purchase order's tolerance.";
    else if (deductionsClaimed > 0) heldReason = "A deduction was claimed on this bill.";
    else if (autoApproval.note) {
      heldReason = autoApproval.note.replace(HELD_NOTE_PREFIX, "");
    }
    if (heldReason) {
      const { error: noteError } = await billWriter
        .from("vendor_bills")
        .update({ auto_approval_note: `${HELD_NOTE_PREFIX}${heldReason}` })
        .eq("id", bill.id);
      if (noteError) console.error("[bills] saving the held reason failed:", noteError.message);
    }
  }
  const { data: scheduled } = autoApproval.autoApproved
    ? await supabase.from("vendor_bills").select("payment_batch_date").eq("id", bill.id).single()
    : { data: null };

  if (autoApproval.autoApproved) {
    sendPushToProcurementRoles({
      title: "Invoice Auto-Approved",
      body: autoApprovalSource === "amc_cycle"
        ? `${bill.bill_number} — ₹${parsed.data.total_amount.toLocaleString("en-IN")} auto-approved (AMC contract already approved)`
        : `${bill.bill_number} — ₹${parsed.data.total_amount.toLocaleString("en-IN")} auto-approved under a recurring bill rule`,
      url: `/procurement/bills/${bill.id}`,
      tag: `bill-approval-${bill.id}`,
    }).catch((err) => console.error("[push] auto-approve notification failed:", err));
  } else {
    sendPushToProcurementRoles({
      title: "Invoice Pending Payment Approval",
      body: `${bill.bill_number} — ₹${parsed.data.total_amount.toLocaleString("en-IN")} requires payment approval`,
      url: `/procurement/bills/${bill.id}`,
      tag: `bill-approval-${bill.id}`,
    }).catch((err) => console.error("[push] new bill notification failed:", err));
  }

  // Teach the connection the wording on this bill, if asked. Best-effort: it never undoes the bill.
  const warnings: string[] = [...accountWarnings, ...deductionWarnings];
  if (rememberName) {
    const r = await rememberConnectionName(createAdminClient(), {
      connectionId: rememberName.connection_id,
      name: rememberName.name,
      userId: dbUser.id,
      billId: bill.id,
    });
    if (r.warning) warnings.push(r.warning);
  }

  return NextResponse.json({
    data: {
      id: bill.id,
      bill_number: bill.bill_number,
      auto_approved: autoApproval.autoApproved,
      payment_batch_date: scheduled?.payment_batch_date ?? null,
      held_reason: heldReason,
      ...(electricityExtra ? { location_id: electricityExtra.location_id, connection_id: electricityExtra.connection_id } : {}),
    },
    ...(warnings.length ? { warnings } : {}),
  }, { status: 201 });
}
