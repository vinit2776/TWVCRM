import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { z } from "zod";
import { requestAccountFields, resolveRequestAccount } from "@/lib/procurement/request-account";
import { exceedsProposalCap, lineContractTotal, proposalCapMessage } from "@/lib/procurement/proposal-cap";
import { PROCUREMENT_APPROVAL_THRESHOLDS, ITEM_UNITS, CENTER_SCOPED_DEPARTMENTS, PRICE_TOLERANCE_MAX_PERCENT } from "@/lib/constants";

const createPrItemSchema = z.object({
  item_id: z.string().uuid().optional().nullable(),
  item_name: z.string().min(1),
  quantity: z.number().positive(),
  unit: z.enum(ITEM_UNITS),
  estimated_price: z.number().min(0).optional().nullable(),
  notes: z.string().optional(),
  // AMC requests: the asset this line covers (one line per asset).
  linked_asset_id: z.string().uuid().optional().nullable(),
  // AMC set up from a vendor proposal: that line's contract total before GST. The agreed
  // value may be lowered from it, never raised (see proposal-cap.ts).
  proposal_line_total: z.number().positive().optional().nullable(),
});

const createPrSchema = z.object({
  company_id: z.string().uuid("Select which company this request is for"),
  department: z.enum(["pantry", "maintenance", "administration", "asset", "amc", "reimbursement"]),
  location_id: z.string().uuid().optional().nullable(),
  notes: z.string().optional(),
  expenditure_type: z.enum(["operational", "amc"]).default("operational"),
  // Room the requester wants between this estimate and the final vendor invoice.
  // The approver accepts or changes it (tolerance_percent is set at approval).
  tolerance_requested_percent: z.number().int().min(0).max(PRICE_TOLERANCE_MAX_PERCENT).default(0),
  tolerance_reason: z.string().trim().optional().nullable(),
  items: z.array(createPrItemSchema).min(1, "At least one item is required"),
  ...requestAccountFields,
  submit: z.boolean().optional(), // If true, create in "submitted" state

  // Reimbursement fields — only used when department='reimbursement'. Identifies
  // which customer/contract this spend will ultimately be billed back to.
  billable_contract_id: z.string().uuid().optional().nullable(),

  // AMC fields — only used when department='amc'. Validated leniently here;
  // the form gates the required ones client-side and the PO step re-validates.
  service_item_name: z.string().optional().nullable(),
  linked_asset_id: z.string().uuid().optional().nullable(),
  amc_coverage_type: z.enum(["comprehensive", "labour_only"]).optional().nullable(),
  amc_start_date: z.string().optional().nullable(),
  amc_end_date: z.string().optional().nullable(),
  amc_visits_covered: z.number().int().positive().optional().nullable(),
  // A contract already running when entered here: cycles settled and visits done before.
  opening_cycles: z.number().int().min(0).max(120).default(0),
  opening_visits: z.number().int().min(0).max(500).default(0),
  amc_contact_name: z.string().optional().nullable(),
  amc_helpline_number: z.string().optional().nullable(),
  amc_contact_email: z.string().email().optional().nullable().or(z.literal("")),
  amc_escalation_name: z.string().optional().nullable(),
  amc_escalation_phone: z.string().optional().nullable(),
  amc_escalation2_name: z.string().optional().nullable(),
  amc_escalation2_phone: z.string().optional().nullable(),
  advance_amount: z.number().min(0).optional().nullable(),
  advance_payment_mode: z.enum(["neft", "rtgs", "imps", "bank_transfer", "cheque", "cash"]).optional().nullable(),
  advance_notes: z.string().optional().nullable(),
}).refine((data) => data.tolerance_requested_percent === 0 || !!data.tolerance_reason, {
  message: "Say why the final invoice may differ from the estimate",
  path: ["tolerance_reason"],
}).refine((data) => data.department !== "reimbursement" || !!data.billable_contract_id, {
  message: "billable_contract_id is required when department is 'reimbursement'",
  path: ["billable_contract_id"],
}).refine(
  (data) => !(CENTER_SCOPED_DEPARTMENTS as readonly string[]).includes(data.department) || !!data.location_id,
  {
    message: "Select which center this request is for",
    path: ["location_id"],
  }
);

export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  const { searchParams } = new URL(request.url);
  const status = searchParams.get("status");
  const department = searchParams.get("department");
  const locationId = searchParams.get("location_id");
  const companyId = searchParams.get("company_id");
  const search = searchParams.get("search")?.trim() ?? "";
  const page = Math.max(1, parseInt(searchParams.get("page") || "1"));
  const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") || "25")));
  const offset = (page - 1) * limit;
  // "all" bypasses pagination for summary/grouping views that need every matching row —
  // capped at 1000 since this endpoint is always scoped to a department/date-range in practice.
  const fetchAll = searchParams.get("all") === "1";
  const ALL_ROWS_CAP = 1000;

  // Opt-in so the many other callers of this list don't pay for the extra join.
  const includeQuotations = searchParams.get("include_quotations") === "1";
  // Opt-in too: line items + vendor so list rows can say what the request is for.
  const includeSummary = searchParams.get("include_summary") === "1";

  let query = supabase
    .from("purchase_requests")
    .select(
      `*, locations(id, name), companies(id, name, brand_name), requester:users!purchase_requests_requested_by_fkey(id, full_name, email), approver:users!purchase_requests_approved_by_fkey(id, full_name, email)${includeQuotations ? ", material_request_quotations(id, vendor_name, amount)" : ""}${includeSummary ? ", purchase_request_items(id, item_name, quantity, unit), purchase_orders(id, procurement_vendors(name))" : ""}`,
      { count: "exact" }
    )
    .order("created_at", { ascending: false });

  query = fetchAll ? query.limit(ALL_ROWS_CAP) : query.range(offset, offset + limit - 1);

  // Only procurement roles can see all; others are blocked at the route level
  if (!["admin", "manager", "office_admin", "coordinator"].includes(dbUser.role)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  const fromDate = searchParams.get("from_date");
  const toDate = searchParams.get("to_date");
  const expenditureType = searchParams.get("expenditure_type");

  // "active" is a meta-status: all non-cancelled, non-rejected.
  // "committed" is a meta-status: approved and beyond — matches what the budget bar counts as spend.
  if (status === "active") {
    query = query.not("status", "in", '("cancelled","rejected")');
  } else if (status === "committed") {
    query = query.in("status", ["approved", "partially_ordered", "po_created"]);
  } else if (status) {
    query = query.eq("status", status);
  }
  if (department) query = query.eq("department", department);
  if (locationId) query = query.eq("location_id", locationId);
  if (companyId) query = query.eq("company_id", companyId);
  if (fromDate) query = query.gte("created_at", fromDate);
  if (toDate) query = query.lte("created_at", toDate);
  if (expenditureType) query = query.eq("expenditure_type", expenditureType);

  // Search: require ≥3 chars to prevent full-table scans on short terms
  if (search.length >= 3) {
    query = query.ilike("pr_number", `%${search}%`);
  }

  const { data, error, count } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Tag requests raised from a ticket. A second query, not a join, so the list still
  // loads if the link column is not there yet.
  const rows = (data ?? []) as unknown as Array<{ facility_issue_id?: string | null; facility_issue?: unknown }>;
  const issueIds = [...new Set(rows.map((r) => r.facility_issue_id).filter((v): v is string => !!v))];
  if (issueIds.length) {
    const { data: issues } = await supabase.from("facility_issues").select("id, issue_number").in("id", issueIds);
    for (const row of rows) row.facility_issue = issues?.find((i) => i.id === row.facility_issue_id) ?? null;
  }

  return NextResponse.json({
    data,
    pagination: {
      page,
      limit,
      total: count ?? 0,
      totalPages: Math.ceil((count ?? 0) / limit),
    },
  });
}

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });
  if (!["admin", "manager", "office_admin", "coordinator"].includes(dbUser.role)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  const body = await request.json();
  const parsed = createPrSchema.safeParse(body);
  if (!parsed.success) {
    const flat = parsed.error.flatten();
    const msg = Object.entries(flat.fieldErrors).map(([k, v]) => `${k}: ${(v as string[]).join(", ")}`).join("; ");
    return NextResponse.json({ error: msg || "Invalid request data" }, { status: 400 });
  }

  const { items, submit, billing_account_id, new_billing_account, ...prData } = parsed.data;
  // Service/AMC contracts bill fixed cycle amounts — tolerance never applies.
  if (prData.department === "amc") {
    prData.tolerance_requested_percent = 0;
    prData.tolerance_reason = null;
  }
  if (prData.tolerance_requested_percent === 0) prData.tolerance_reason = null;
  // Only a running AMC has an opening position.
  if (prData.department !== "amc") {
    prData.opening_cycles = 0;
    prData.opening_visits = 0;
  }

  // One line per asset — the same asset on two lines would double-count it.
  if (prData.department === "amc") {
    const assetIds = items.map((i) => i.linked_asset_id).filter((a): a is string => !!a);
    if (new Set(assetIds).size !== assetIds.length) {
      return NextResponse.json({ error: "Each asset can only appear on one line" }, { status: 400 });
    }
  }

  // A proposal's value can be lowered but never raised.
  if (prData.department === "amc") {
    for (const item of items) {
      if (item.proposal_line_total == null) continue;
      const over = exceedsProposalCap(
        { quantity: item.quantity, perCycleCost: item.estimated_price ?? 0, cap: item.proposal_line_total },
        prData.opening_cycles ?? 0
      );
      if (over) return NextResponse.json({ error: proposalCapMessage(item.proposal_line_total) }, { status: 422 });
    }
  }

  // Compute total estimated
  const totalEstimated = items.reduce((sum, item) => {
    if (item.estimated_price && item.quantity) {
      return sum + item.quantity * item.estimated_price;
    }
    return sum;
  }, 0);

  // pr_number is assigned by the generate_purchase_request_number() DB
  // trigger, company-scoped via prData.company_id — see
  // 00541_procurement_number_counters.sql.
  const status = submit ? "submitted" : "draft";
  const account = await resolveRequestAccount(dbUser, { billing_account_id, new_billing_account });
  if ("error" in account) return NextResponse.json({ error: account.error }, { status: account.status });

  const { data: pr, error: prError } = await supabase
    .from("purchase_requests")
    .insert({
      ...prData,
      // Only sent when chosen, so requests keep saving before the column exists.
      ...(account.accountId ? { billing_account_id: account.accountId } : {}),
      status,
      requested_by: dbUser.id,
      total_estimated_amount: totalEstimated,
    })
    .select("id, pr_number")
    .single();

  if (prError) return NextResponse.json({ error: prError.message }, { status: 500 });

  // Insert line items
  const lineItems = items.map((item) => ({
    pr_id: pr.id,
    item_id: item.item_id || null,
    item_name: item.item_name,
    quantity: item.quantity,
    unit: item.unit,
    estimated_price: item.estimated_price || null,
    total_estimated: item.estimated_price ? item.quantity * item.estimated_price : null,
    notes: item.notes || null,
    // Only AMC lines are tied to an asset.
    linked_asset_id: prData.department === "amc" ? item.linked_asset_id || null : null,
    proposal_line_total: prData.department === "amc" ? item.proposal_line_total ?? null : null,
  }));

  const { error: itemsError } = await supabase.from("purchase_request_items").insert(lineItems);
  if (itemsError) return NextResponse.json({ error: itemsError.message }, { status: 500 });

  // Record what the proposal said against what was agreed, when it was lowered.
  const proposalTotal = items.reduce((sum, i) => sum + (i.proposal_line_total ?? 0), 0);
  const agreedTotal = items.reduce(
    (sum, i) => sum + (i.proposal_line_total != null ? lineContractTotal(i.quantity, prData.opening_cycles ?? 0, i.estimated_price ?? 0) : 0),
    0
  );
  await logAudit(supabase, {
    entityType: "purchase_request",
    entityId: pr.id,
    action: "create",
    performedBy: dbUser.id,
    ...(proposalTotal > 0 && agreedTotal < proposalTotal - 0.5
      ? { changes: { proposal_value_lowered: { old: proposalTotal, new: agreedTotal } } }
      : {}),
  });

  return NextResponse.json({ data: { id: pr.id, pr_number: pr.pr_number } }, { status: 201 });
}
