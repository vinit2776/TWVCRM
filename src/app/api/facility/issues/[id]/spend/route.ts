import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { logIssueEvent } from "@/lib/facility";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { getApprovalThreshold } from "@/lib/procurement/approval-threshold";
import {
  SPEND_DEPARTMENTS,
  decisionBlockReason,
  eligibleApprovers,
  isSpendSchemaMissing,
  livePettyEntries,
  pettyRemaining,
  spendState,
} from "@/lib/task-spend";
import { loadSpendPeople, loadSpendRows } from "@/lib/task-spend-server";
import { getSlipSettings } from "@/lib/petty-cash-slips-server";
import { notSetUp, spendContext as context } from "@/lib/task-spend-access";

const fields = {
  amount: z.number().positive("Enter the estimated amount").max(10_000_000),
  purpose: z.string().trim().min(3, "Say what the money is for").max(300),
};

const raiseSchema = z.object({
  ...fields,
  company_id: z.string().uuid("Select which company pays"),
  department: z.enum(SPEND_DEPARTMENTS).default("maintenance"),
  vendor_id: z.string().uuid().nullish(),
  vendor_name: z.string().trim().max(150).nullish(),
  po_suggested: z.boolean().default(false),
  // Set once the user has seen the "there is already a request" warning.
  confirm_duplicate: z.boolean().default(false),
});

const changeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("resubmit"), pr_id: z.string().uuid(), ...fields }),
  z.object({ action: z.literal("withdraw"), pr_id: z.string().uuid() }),
]);

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: Params) {
  const { id } = await params;
  const ctx = await context(id);
  if ("error" in ctx) return ctx.error;
  const { supabase, dbUser, issue, canRaise } = ctx;
  const admin = createAdminClient();

  const { rows, error } = await loadSpendRows(admin, id);
  if (isSpendSchemaMissing(error)) return NextResponse.json({ data: null, not_set_up: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const [people, threshold, companies, vendors, staff] = await Promise.all([
    loadSpendPeople(admin, rows.flatMap((r) => [r.requested_by, r.spend_paid_staff_id].filter((v): v is string => !!v))),
    getApprovalThreshold(supabase),
    admin.from("companies").select("id, name, brand_name").order("name"),
    canRaise
      ? admin.from("procurement_vendors").select("id, name").eq("is_active", true).order("name")
      : Promise.resolve({ data: [] }),
    canRaise
      ? admin.from("users").select("id, full_name").eq("is_active", true).order("full_name")
      : Promise.resolve({ data: [] }),
  ]);
  const nameOf = (uid: string | null) => people.find((p) => p.id === uid)?.full_name ?? null;
  const location = Array.isArray(issue.location) ? issue.location[0] : issue.location;
  // With cash slips on, company cash is recorded on the person's slip, not as a petty cash expense.
  const slipsOn = (await getSlipSettings(admin)).enabled;
  const { data: openSlips } = slipsOn
    ? await admin.from("petty_cash_slips").select("id, slip_number, purpose, amount")
        .eq("person_id", dbUser.id).eq("kind", "cash").in("status", ["with_person", "sent"]).order("created_at", { ascending: false })
    : { data: [] };

  return NextResponse.json({
    data: {
      requests: rows.map((row) => ({
        ...row,
        requester_name: nameOf(row.requested_by),
        approver_name: nameOf(row.approved_by),
        spend_bill_path: undefined,
        has_bill: !!row.spend_bill_path,
        staff_name: nameOf(row.spend_paid_staff_id ?? null),
        can_confirm: row.status === "submitted" && !!row.spend_paid_on && row.spend_verbal_approver_id === dbUser.id,
        can_repay:
          row.status === "approved" && row.spend_paid_by === "staff" && !row.spend_repaid_on &&
          ["admin", "accounts"].includes(dbUser.role) && row.spend_paid_staff_id !== dbUser.id,
        can_claim:
          canRaise && row.status === "approved" && row.spend_po_required === false && !row.spend_paid_on &&
          (row.bills?.length ?? 0) === 0 && (row.po_numbers?.length ?? 0) === 0 && livePettyEntries(row.petty).length === 0,
        can_use_cash:
          slipsOn && canRaise && row.status === "approved" && row.spend_po_required === false && !row.spend_paid_on &&
          (row.bills?.length ?? 0) === 0 && (row.po_numbers?.length ?? 0) === 0 &&
          pettyRemaining(Number(row.total_estimated_amount), row.petty) > 0,
        can_pay_petty:
          !slipsOn && canRaise && row.status === "approved" && row.spend_po_required === false && !row.spend_paid_on &&
          (row.bills?.length ?? 0) === 0 && (row.po_numbers?.length ?? 0) === 0 &&
          pettyRemaining(Number(row.total_estimated_amount), row.petty) > 0,
        petty_remaining: pettyRemaining(Number(row.total_estimated_amount), row.petty),
        can_withdraw_claim:
          row.spend_claim_amount != null && !row.spend_repaid_on &&
          (row.spend_paid_staff_id === dbUser.id || dbUser.role === "admin"),
        can_return_claim:
          row.spend_claim_amount != null && !row.spend_repaid_on &&
          ["admin", "accounts"].includes(dbUser.role) && row.spend_paid_staff_id !== dbUser.id,
        state: spendState({ ...row, requester_name: nameOf(row.requested_by) }, { people, threshold, viewerId: dbUser.id }),
        decision_block: decisionBlockReason(dbUser, row, threshold),
        can_change: row.requested_by === dbUser.id || ["admin", "manager", "office_admin"].includes(dbUser.role),
      })),
      can_raise: canRaise,
      slips_on: slipsOn,
      open_slips: (openSlips ?? []).map((s) => ({ ...s, amount: Number(s.amount) })),
      can_decide_role: ["admin", "manager"].includes(dbUser.role),
      can_open_mr: ["admin", "manager", "office_admin", "coordinator"].includes(dbUser.role),
      can_add_bill: ["admin", "manager", "office_admin"].includes(dbUser.role),
      threshold,
      companies: companies.data ?? [],
      default_company_id: location?.company_id ?? null,
      vendors: vendors.data ?? [],
      staff: staff.data ?? [],
      approvers: people.filter((p) => p.role === "admin" || p.role === "manager").map(({ id: uid, full_name, role }) => ({ id: uid, full_name, role })),
      viewer_id: dbUser.id,
    },
  });
}

export async function POST(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const ctx = await context(id);
  if ("error" in ctx) return ctx.error;
  const { supabase, dbUser, issue, canRaise } = ctx;
  if (!canRaise) {
    return NextResponse.json({ error: "Only people working on this ticket can add a spend" }, { status: 403 });
  }

  const parsed = raiseSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const input = parsed.data;
  if (!issue.location_id) {
    return NextResponse.json({ error: "Set the centre on this ticket first" }, { status: 422 });
  }

  // Service role: assignees outside the procurement roles raise these too.
  const admin = createAdminClient();
  const { rows, error: loadError } = await loadSpendRows(admin, id);
  if (isSpendSchemaMissing(loadError)) return notSetUp();
  if (loadError) return NextResponse.json({ error: loadError.message }, { status: 500 });

  const open = rows.find((r) => ["submitted", "rejected"].includes(r.status));
  if (open && !input.confirm_duplicate) {
    return NextResponse.json(
      { error: `${open.pr_number} is already open on this ticket`, duplicate: open.pr_number },
      { status: 409 }
    );
  }

  let vendorName = input.vendor_name || null;
  if (input.vendor_id) {
    const { data: vendor } = await admin.from("procurement_vendors").select("name").eq("id", input.vendor_id).maybeSingle();
    if (!vendor) return NextResponse.json({ error: "Vendor not found" }, { status: 422 });
    vendorName = vendor.name;
  }

  const { data: pr, error } = await admin
    .from("purchase_requests")
    .insert({
      company_id: input.company_id,
      department: input.department,
      location_id: issue.location_id,
      status: "submitted",
      requested_by: dbUser.id,
      total_estimated_amount: input.amount,
      notes: input.purpose,
      facility_issue_id: id,
      spend_vendor_id: input.vendor_id ?? null,
      spend_vendor_name: vendorName,
      spend_po_suggested: input.po_suggested,
      spend_after_work: ["resolved", "closed"].includes(issue.status),
    })
    .select("id, pr_number")
    .single();
  if (isSpendSchemaMissing(error)) return notSetUp();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const { error: itemError } = await admin.from("purchase_request_items").insert({
    pr_id: pr.id,
    item_name: input.purpose,
    quantity: 1,
    unit: "lumpsum",
    estimated_price: input.amount,
    total_estimated: input.amount,
  });
  if (itemError) {
    // A request without its line cannot be ordered; take it back out rather than leave it half made.
    await admin.from("purchase_requests").delete().eq("id", pr.id);
    return NextResponse.json({ error: itemError.message }, { status: 500 });
  }

  const amount = `₹${input.amount.toLocaleString("en-IN")}`;
  logAudit(supabase, { entityType: "purchase_request", entityId: pr.id, action: "create", performedBy: dbUser.id });
  await logIssueEvent(admin, {
    issueId: id,
    eventType: "spend_requested",
    actorId: dbUser.id,
    message: `Asked to spend ${amount} (${pr.pr_number}): ${input.purpose}`,
  });
  await notifyApprovers(admin, supabase, {
    requestedBy: dbUser.id,
    amount: input.amount,
    title: `${issue.issue_number}: ${amount} needs approval`,
    body: `${dbUser.full_name}: ${input.purpose}`,
    issueId: id,
  });

  return NextResponse.json({ data: pr }, { status: 201 });
}

export async function PATCH(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const ctx = await context(id);
  if ("error" in ctx) return ctx.error;
  const { supabase, dbUser, issue } = ctx;

  const parsed = changeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const input = parsed.data;

  const admin = createAdminClient();
  const { rows, error: loadError } = await loadSpendRows(admin, id);
  if (isSpendSchemaMissing(loadError)) return notSetUp();
  if (loadError) return NextResponse.json({ error: loadError.message }, { status: 500 });
  const row = rows.find((r) => r.id === input.pr_id);
  if (!row) return NextResponse.json({ error: "Request not found on this ticket" }, { status: 404 });
  if (row.requested_by !== dbUser.id && !["admin", "manager", "office_admin"].includes(dbUser.role)) {
    return NextResponse.json({ error: "Only the person who raised it can change it" }, { status: 403 });
  }

  if (input.action === "resubmit" && row.spend_paid_on) {
    return NextResponse.json({ error: "Withdraw this past payment and enter it again" }, { status: 422 });
  }
  const allowed = input.action === "resubmit" ? ["rejected"] : ["submitted", "rejected"];
  if (!allowed.includes(row.status)) {
    return NextResponse.json({ error: "This request has moved on and can no longer be changed here" }, { status: 422 });
  }

  const update =
    input.action === "withdraw"
      ? { status: "cancelled", status_before_cancel: row.status }
      : {
          status: "submitted",
          total_estimated_amount: input.amount,
          notes: input.purpose,
          rejection_reason: null,
          approved_by: null,
          approved_at: null,
        };

  // Guarded on the status we read, so an approval made meanwhile is not overwritten.
  const { data: changed, error } = await admin
    .from("purchase_requests").update(update).eq("id", row.id).eq("status", row.status).select("id");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!changed?.length) return NextResponse.json({ error: "Someone else just updated this. Refresh and look again" }, { status: 409 });

  if (input.action === "resubmit") {
    const { error: itemError } = await admin
      .from("purchase_request_items")
      .update({ item_name: input.purpose, estimated_price: input.amount, total_estimated: input.amount })
      .eq("pr_id", row.id);
    if (itemError) return NextResponse.json({ error: itemError.message }, { status: 500 });
  }

  logAudit(supabase, {
    entityType: "purchase_request",
    entityId: row.id,
    action: "update",
    performedBy: dbUser.id,
    changes: { status: { old: row.status, new: update.status } },
  });
  await logIssueEvent(admin, {
    issueId: id,
    eventType: input.action === "withdraw" ? "spend_withdrawn" : "spend_requested",
    actorId: dbUser.id,
    message: input.action === "withdraw" ? `Withdrew ${row.pr_number}` : `Sent ${row.pr_number} again`,
  });
  if (input.action === "resubmit") {
    await notifyApprovers(admin, supabase, {
      requestedBy: row.requested_by,
      amount: input.amount,
      title: `${issue.issue_number}: ₹${input.amount.toLocaleString("en-IN")} sent again for approval`,
      body: `${dbUser.full_name}: ${input.purpose}`,
      issueId: id,
    });
  }

  return NextResponse.json({ ok: true });
}

async function notifyApprovers(
  admin: ReturnType<typeof createAdminClient>,
  supabase: Awaited<ReturnType<typeof createClient>>,
  input: { requestedBy: string; amount: number; title: string; body: string; issueId: string }
) {
  try {
    const [people, threshold] = await Promise.all([loadSpendPeople(admin), getApprovalThreshold(supabase)]);
    const approvers = eligibleApprovers(
      people,
      { requested_by: input.requestedBy, total_estimated_amount: input.amount },
      threshold
    );
    await createNotificationsForUsers(approvers.map((a) => a.id), {
      type: "task_spend_approval",
      title: input.title,
      body: input.body,
      entityType: "facility_issue",
      entityId: input.issueId,
      url: `/facility/issues/${input.issueId}?focus=spend`,
    });
  } catch (err) {
    console.error("[task-spend] approver notification failed:", err instanceof Error ? err.message : "unknown");
  }
}
