import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { logIssueEvent } from "@/lib/facility";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { getApprovalThreshold } from "@/lib/procurement/approval-threshold";
import { formatDate } from "@/lib/utils";
import { todayIst } from "@/lib/payment-dates";
import {
  PAID_BY,
  PAID_MODES,
  REPAY_MODES,
  SPEND_DEPARTMENTS,
  isSpendSchemaMissing,
  livePettyEntries,
  verbalApproverBlockReason,
} from "@/lib/task-spend";
import { loadSpendPeople, loadSpendRows } from "@/lib/task-spend-server";
import { notSetUp, spendContext } from "@/lib/task-spend-access";
import { getSlipSettings } from "@/lib/petty-cash-slips-server";

// A record of money that has already moved. Nothing here pays anyone, and no vendor
// bill or petty cash entry is created.

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date");

const recordSchema = z.object({
  amount: z.number().positive("Enter the amount paid").max(10_000_000),
  purpose: z.string().trim().min(3, "Say what the money was for").max(300),
  company_id: z.string().uuid("Select which company paid"),
  department: z.enum(SPEND_DEPARTMENTS).default("maintenance"),
  vendor_id: z.string().uuid().nullish(),
  vendor_name: z.string().trim().max(150).nullish(),
  paid_on: date,
  paid_mode: z.enum(PAID_MODES),
  paid_reference: z.string().trim().max(120).nullish(),
  paid_by: z.enum(PAID_BY),
  paid_staff_id: z.string().uuid().nullish(),
  approver_id: z.string().uuid("Name who approved it"),
  existing_ref: z.string().trim().max(60).nullish(),
  confirm_duplicate: z.boolean().default(false),
});

const changeSchema = z.discriminatedUnion("action", [
  // A staff member paid an approved no-PO spend from their own money and claims it back.
  z.object({
    action: z.literal("claim"),
    pr_id: z.string().uuid(),
    amount: z.number().positive("Enter the amount you paid").max(10_000_000),
    paid_on: date,
    paid_mode: z.enum(PAID_MODES),
    paid_reference: z.string().trim().max(120).nullish(),
  }),
  z.object({ action: z.literal("withdraw_claim"), pr_id: z.string().uuid() }),
  z.object({ action: z.literal("return_claim"), pr_id: z.string().uuid(), reason: z.string().trim().min(3, "Say what is wrong").max(300) }),
  z.object({ action: z.literal("confirm"), pr_id: z.string().uuid() }),
  z.object({ action: z.literal("not_approved"), pr_id: z.string().uuid(), reason: z.string().trim().min(3, "Say why").max(300) }),
  z.object({
    action: z.literal("repaid"),
    pr_id: z.string().uuid(),
    repaid_on: date,
    repaid_mode: z.enum(REPAY_MODES),
    repaid_reference: z.string().trim().max(120).nullish(),
  }),
]);

type Params = { params: Promise<{ id: string }> };

const rupees = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;

export async function POST(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const ctx = await spendContext(id);
  if ("error" in ctx) return ctx.error;
  const { supabase, dbUser, issue, canRaise } = ctx;
  if (!canRaise) {
    return NextResponse.json({ error: "Only people working on this ticket can record a payment on it" }, { status: 403 });
  }

  const parsed = recordSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const input = parsed.data;
  if (input.paid_on > todayIst()) {
    return NextResponse.json({ error: "The payment date cannot be in the future" }, { status: 400 });
  }
  // Company cash is tracked on the person's slip now; a note here would not touch the cash box.
  if (input.paid_by === "petty_cash" && (await getSlipSettings(createAdminClient())).enabled) {
    return NextResponse.json({ error: "For company cash, use “I used company cash” on the approved spend, or add the bill under Petty Cash → My spends." }, { status: 422 });
  }
  if (input.paid_by === "staff" && !input.paid_staff_id) {
    return NextResponse.json({ error: "Choose who paid from their own money" }, { status: 400 });
  }
  const staffPaidId = input.paid_by === "staff" ? input.paid_staff_id ?? null : null;
  if (!issue.location_id) return NextResponse.json({ error: "Set the centre on this ticket first" }, { status: 422 });

  const admin = createAdminClient();
  const { rows, error: loadError } = await loadSpendRows(admin, id);
  if (isSpendSchemaMissing(loadError)) return notSetUp();
  if (loadError) return NextResponse.json({ error: loadError.message }, { status: 500 });

  const same = rows.find((r) => r.status !== "cancelled" && Number(r.total_estimated_amount) === input.amount);
  if (same && !input.confirm_duplicate) {
    return NextResponse.json(
      { error: `${same.pr_number} on this ticket is for the same amount`, duplicate: same.pr_number },
      { status: 409 }
    );
  }

  const [people, threshold] = await Promise.all([loadSpendPeople(admin), getApprovalThreshold(supabase)]);
  const blocked = verbalApproverBlockReason(
    people.find((p) => p.id === input.approver_id),
    { amount: input.amount, staffPaidId },
    threshold
  );
  if (blocked) return NextResponse.json({ error: blocked }, { status: 422 });

  let vendorName = input.vendor_name || null;
  if (input.vendor_id) {
    const { data: vendor } = await admin.from("procurement_vendors").select("name").eq("id", input.vendor_id).maybeSingle();
    if (!vendor) return NextResponse.json({ error: "Vendor not found" }, { status: 422 });
    vendorName = vendor.name;
  }

  // The approver entering it themselves is the confirmation; anyone else needs theirs.
  const confirmed = input.approver_id === dbUser.id;
  // Dated to the day paid, so budgets count it in that month. Noon IST keeps the day stable.
  const paidAt = `${input.paid_on}T12:00:00+05:30`;

  const { data: pr, error } = await admin
    .from("purchase_requests")
    .insert({
      company_id: input.company_id,
      department: input.department,
      location_id: issue.location_id,
      status: confirmed ? "approved" : "submitted",
      requested_by: dbUser.id,
      total_estimated_amount: input.amount,
      notes: input.purpose,
      created_at: paidAt,
      approved_by: confirmed ? dbUser.id : null,
      approved_at: confirmed ? paidAt : null,
      facility_issue_id: id,
      spend_vendor_id: input.vendor_id ?? null,
      spend_vendor_name: vendorName,
      spend_po_required: false,
      spend_after_work: true,
      spend_paid_on: input.paid_on,
      spend_paid_mode: input.paid_mode,
      spend_paid_reference: input.paid_reference || null,
      spend_paid_by: input.paid_by,
      spend_paid_staff_id: staffPaidId,
      spend_verbal_approver_id: input.approver_id,
      spend_existing_ref: input.existing_ref || null,
      spend_recorded_at: new Date().toISOString(),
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
    await admin.from("purchase_requests").delete().eq("id", pr.id);
    return NextResponse.json({ error: itemError.message }, { status: 500 });
  }

  const approverName = people.find((p) => p.id === input.approver_id)?.full_name ?? "—";
  logAudit(supabase, { entityType: "purchase_request", entityId: pr.id, action: "create", performedBy: dbUser.id });
  await logIssueEvent(admin, {
    issueId: id,
    eventType: "spend_paid_recorded",
    actorId: dbUser.id,
    message: `Recorded ${rupees(input.amount)} paid on ${formatDate(input.paid_on)} (${pr.pr_number}), approved verbally by ${approverName}`,
  });
  const link = { entityType: "facility_issue", entityId: id, url: `/facility/issues/${id}?focus=spend` };
  if (!confirmed) {
    await createNotificationsForUsers([input.approver_id], {
      type: "task_spend_approval",
      title: `${issue.issue_number}: confirm you approved ${rupees(input.amount)}`,
      body: `${dbUser.full_name}: ${input.purpose}`,
      ...link,
    });
  } else if (staffPaidId) {
    await notifyAccountsToRepay(people, staffPaidId, input.amount, issue.issue_number, link);
  }

  return NextResponse.json({ data: { ...pr, confirmed } }, { status: 201 });
}

export async function PATCH(request: NextRequest, { params }: Params) {
  const { id } = await params;
  const ctx = await spendContext(id);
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
  if (!row) return NextResponse.json({ error: "Spend not found on this ticket" }, { status: 404 });
  if (input.action !== "claim" && !row.spend_paid_on) {
    return NextResponse.json({ error: "Nothing has been paid on this spend yet" }, { status: 404 });
  }

  const [people, threshold] = await Promise.all([loadSpendPeople(admin), getApprovalThreshold(supabase)]);
  // A claim can be for less than was approved; that is what gets repaid.
  const amount = Number(row.spend_claim_amount ?? row.total_estimated_amount);
  let update: Record<string, unknown>;
  let message: string;
  const isClaimRow = row.spend_claim_amount != null;

  if (input.action === "claim") {
    if (!ctx.canRaise) {
      return NextResponse.json({ error: "Only people working on this ticket can claim money back on it" }, { status: 403 });
    }
    if (row.status !== "approved" || row.spend_po_required !== false || row.spend_paid_on || (row.bills?.length ?? 0) > 0 || (row.po_numbers?.length ?? 0) > 0 || livePettyEntries(row.petty).length > 0) {
      return NextResponse.json({ error: "Only an approved spend with no purchase order, no vendor bill and no petty cash expense can be claimed" }, { status: 422 });
    }
    if (input.amount > Number(row.total_estimated_amount)) {
      return NextResponse.json(
        { error: `The approval is for ${rupees(Number(row.total_estimated_amount))}. Ask the approver to approve the extra first, then claim` },
        { status: 422 }
      );
    }
    if (input.paid_on > todayIst()) {
      return NextResponse.json({ error: "The payment date cannot be in the future" }, { status: 400 });
    }
    update = {
      spend_paid_on: input.paid_on,
      spend_paid_mode: input.paid_mode,
      spend_paid_reference: input.paid_reference || null,
      spend_paid_by: "staff",
      spend_paid_staff_id: dbUser.id,
      spend_claim_amount: input.amount,
      spend_recorded_at: new Date().toISOString(),
    };
    message = `${dbUser.full_name} paid ${rupees(input.amount)} from their own money on ${formatDate(input.paid_on)} and claimed it back (${row.pr_number})`;
  } else if (input.action === "withdraw_claim" || input.action === "return_claim") {
    if (!isClaimRow || row.spend_repaid_on) {
      return NextResponse.json({ error: "There is no unpaid claim on this spend" }, { status: 422 });
    }
    if (input.action === "withdraw_claim") {
      if (row.spend_paid_staff_id !== dbUser.id && dbUser.role !== "admin") {
        return NextResponse.json({ error: "Only the person who claimed it can withdraw it" }, { status: 403 });
      }
    } else {
      if (!["admin", "accounts"].includes(dbUser.role)) {
        return NextResponse.json({ error: "Only accounts or an admin can send a claim back" }, { status: 403 });
      }
      if (row.spend_paid_staff_id === dbUser.id) {
        return NextResponse.json({ error: "Someone else has to look at your own claim" }, { status: 403 });
      }
    }
    update = {
      spend_paid_on: null,
      spend_paid_mode: null,
      spend_paid_reference: null,
      spend_paid_by: null,
      spend_paid_staff_id: null,
      spend_claim_amount: null,
    };
    message = input.action === "withdraw_claim"
      ? `Claim of ${rupees(amount)} withdrawn (${row.pr_number})`
      : `Claim of ${rupees(amount)} sent back (${row.pr_number}): ${input.reason}`;
  } else if (input.action === "repaid") {
    if (!["admin", "accounts"].includes(dbUser.role)) {
      return NextResponse.json({ error: "Only accounts or an admin can record a repayment" }, { status: 403 });
    }
    if (row.spend_paid_staff_id === dbUser.id) {
      return NextResponse.json({ error: "Someone else has to record your own repayment" }, { status: 403 });
    }
    if (row.status !== "approved" || row.spend_paid_by !== "staff" || row.spend_repaid_on) {
      return NextResponse.json({ error: "Nothing is waiting to be repaid here" }, { status: 422 });
    }
    if (input.repaid_on > todayIst() || input.repaid_on < (row.spend_paid_on ?? "")) {
      return NextResponse.json({ error: "The repayment date must be between the payment date and today" }, { status: 400 });
    }
    update = {
      spend_repaid_on: input.repaid_on,
      spend_repaid_mode: input.repaid_mode,
      spend_repaid_reference: input.repaid_reference || null,
      spend_repaid_by: dbUser.id,
    };
    message = `Repaid ${rupees(amount)} on ${formatDate(input.repaid_on)} (${row.pr_number})`;
  } else {
    if (row.spend_verbal_approver_id !== dbUser.id) {
      return NextResponse.json({ error: "Only the person named as approver can answer this" }, { status: 403 });
    }
    if (row.status !== "submitted") {
      return NextResponse.json({ error: "This has already been answered" }, { status: 422 });
    }
    if (input.action === "confirm") {
      const blocked = verbalApproverBlockReason(dbUser, { amount, staffPaidId: row.spend_paid_staff_id ?? null }, threshold);
      if (blocked) return NextResponse.json({ error: blocked }, { status: 422 });
      // approved_at follows the payment date, like created_at, for month-wise totals.
      update = { status: "approved", approved_by: dbUser.id, approved_at: row.created_at };
      message = `Confirmed approval of ${rupees(amount)} (${row.pr_number})`;
    } else {
      update = { status: "rejected", approved_by: dbUser.id, approved_at: new Date().toISOString(), rejection_reason: input.reason };
      message = `Said they did not approve ${rupees(amount)} (${row.pr_number}): ${input.reason}`;
    }
  }

  // Guarded on what was read, so two people cannot both act.
  let query = admin.from("purchase_requests").update(update).eq("id", row.id).eq("status", row.status);
  if (input.action === "repaid" || input.action === "withdraw_claim" || input.action === "return_claim") query = query.is("spend_repaid_on", null);
  if (input.action === "claim") query = query.is("spend_paid_on", null);
  const { data: changed, error } = await query.select("id");
  if (error?.message.includes("BOX_SHORT")) {
    return NextResponse.json({ error: "There is not enough cash in the box. Repay by UPI or bank transfer, or request more cash." }, { status: 409 });
  }
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!changed?.length) return NextResponse.json({ error: "Someone else just updated this. Refresh and look again" }, { status: 409 });

  logAudit(supabase, {
    entityType: "purchase_request",
    entityId: row.id,
    action: "update",
    performedBy: dbUser.id,
    changes: Object.fromEntries(Object.entries(update).map(([k, v]) => [k, { old: null, new: v }])),
  });
  await logIssueEvent(admin, { issueId: id, eventType: `spend_${input.action}`, actorId: dbUser.id, message });

  const link = { entityType: "facility_issue", entityId: id, url: `/facility/issues/${id}?focus=spend` };
  if (input.action === "claim") {
    await notifyAccountsToRepay(people, dbUser.id, Number(input.amount), issue.issue_number, link, true);
  } else if (input.action === "return_claim") {
    await createNotificationsForUsers([row.spend_paid_staff_id ?? row.requested_by], {
      type: "task_spend_claim_returned",
      title: `${issue.issue_number}: your claim of ${rupees(amount)} was sent back`,
      body: input.reason,
      ...link,
    });
  } else if (input.action === "withdraw_claim") {
    // Nothing to tell anyone: it never left the ticket.
  } else if (input.action !== "repaid") {
    await createNotificationsForUsers([row.requested_by], {
      type: input.action === "confirm" ? "task_spend_approved" : "task_spend_rejected",
      title: `${issue.issue_number}: ${input.action === "confirm" ? "past payment confirmed" : "past payment not confirmed"}`,
      body: message,
      ...link,
    });
    if (input.action === "confirm" && row.spend_paid_by === "staff" && row.spend_paid_staff_id) {
      await notifyAccountsToRepay(people, row.spend_paid_staff_id, amount, issue.issue_number, link);
    }
  }

  if (input.action === "repaid" && row.spend_paid_staff_id) {
    await createNotificationsForUsers([row.spend_paid_staff_id], {
      type: "task_spend_repaid",
      title: `${issue.issue_number}: ${rupees(amount)} repaid to you`,
      body: message,
      ...link,
    });
  }

  return NextResponse.json({ ok: true });
}

async function notifyAccountsToRepay(
  people: Awaited<ReturnType<typeof loadSpendPeople>>,
  staffId: string,
  amount: number,
  issueNumber: string,
  link: { entityType: string; entityId: string; url: string },
  isClaim = false
) {
  const accounts = people.filter((p) => p.role === "accounts" && p.id !== staffId).map((p) => p.id);
  await createNotificationsForUsers(accounts, {
    type: "task_spend_repay",
    title: `${issueNumber}: ${rupees(amount)} ${isClaim ? "claim to check and repay" : "to be repaid"}`,
    body: isClaim
      ? "A staff member paid this from their own money. Check the bill, then repay it from Acc Payables → Staff claims."
      : "A staff member paid this from their own money. Record the repayment on the ticket.",
    ...link,
  });
}
