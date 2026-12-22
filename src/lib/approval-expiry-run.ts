/**
 * The 14-day approval expiry run. Takes exactly what the admin dry run shows as
 * "would lapse today" and closes each item the way its own reject does, as a
 * reject with EXPIRY_REASON (rent: cancelled). Used by the nightly cron and the
 * admin "Run now" button; both check app_settings.approval_expiry_enabled first.
 *
 * Every write is guarded by the waiting condition, so a decision made after the
 * list was read is never overwritten: zero rows updated is "already decided".
 * The actor is the system: *_by columns are left null (none of them is NOT NULL)
 * and the audit trail records "auto-expiry" as the actor label.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logAudit } from "@/lib/audit";
import { notifyRequesterRejected, type RejectNoticeParams } from "@/lib/notify-rejected";
import { loadExpiryDryRun } from "@/lib/approval-expiry-dry-run";
import { applyEscalationReject } from "@/lib/escalation-reject";
import { ELECTRICITY_REJECT_SELECT, rejectElectricityBill } from "@/lib/electricity-reject";
import { loadSettlementForAction, getLiveSettlement, returnExitSettlement } from "@/lib/exit-settlement-server";
import { recordSpendDecision } from "@/lib/task-spend-server";
import { caseAddendumReference } from "@/lib/addendum/case-addendum";
import { formatDate } from "@/lib/utils";
import {
  EXPIRY_ACTOR_NAME,
  EXPIRY_AUDIT_ACTOR,
  EXPIRY_REASON,
  MAX_EXPIRIES_PER_RUN,
  emptyResult,
  planExpiryRun,
  recordOutcome,
  type ExpirableKind,
  type ExpireOutcome,
  type ExpiryRunResult,
  type ExpiryTarget,
} from "@/lib/approval-expiry-run-plan";

/** The dry-run builder reads as an admin; this id matches nobody, so no "never your own" filter drops anything. */
const SYSTEM_VIEWER = { id: "00000000-0000-0000-0000-000000000000", role: "admin" };

/** Stop starting new items after this long, so the function finishes inside its time limit. */
const TIME_BUDGET_MS = 240_000;

interface Ctx {
  admin: SupabaseClient;
  dryRun: boolean;
  now: string;
}

type Row = Record<string, unknown>;

const ALREADY: ExpireOutcome = { status: "already_decided" };
const WOULD: ExpireOutcome = { status: "expired", note: "dry run: nothing written" };
const done = (note?: string): ExpireOutcome => (note ? { status: "expired", note } : { status: "expired" });
const skip = (why: string): ExpireOutcome => ({ status: "skipped", why });
const one = (v: unknown): Row | null => (Array.isArray(v) ? ((v[0] as Row) ?? null) : ((v as Row) ?? null));
const s = (v: unknown, fallback = "") => (typeof v === "string" && v ? v : fallback);

async function readOne(admin: SupabaseClient, table: string, select: string, id: string): Promise<Row | null> {
  const { data, error } = await admin.from(table).select(select).eq("id", id).maybeSingle();
  if (error) throw new Error(`${table}: ${error.message}`);
  return (data as Row | null) ?? null;
}

/** True when the guarded update changed a row; false means someone decided it first. */
function changed(res: { data: unknown; error: { message: string } | null }, table: string): boolean {
  if (res.error) throw new Error(`${table}: ${res.error.message}`);
  return Array.isArray(res.data) ? res.data.length > 0 : !!res.data;
}

function audit(ctx: Ctx, entityType: Parameters<typeof logAudit>[1]["entityType"], entityId: string, action: Parameters<typeof logAudit>[1]["action"], changes: Record<string, { old: unknown; new: unknown }>) {
  return logAudit(ctx.admin, {
    entityType,
    entityId,
    action,
    performedBy: EXPIRY_AUDIT_ACTOR,
    changes: { ...changes, auto_expiry: { old: null, new: EXPIRY_REASON } },
  });
}

/** The requester notice every kind sends: "Auto-expiry rejected it: "<reason>"." with an Open link. */
function tell(p: Omit<RejectNoticeParams, "actorId" | "actorName" | "reason">) {
  return notifyRequesterRejected({ nextStep: "", ...p, actorId: null, actorName: EXPIRY_ACTOR_NAME, reason: EXPIRY_REASON });
}

// ── Per kind ────────────────────────────────────────────────────────────────

/** Escalation changes and ad hoc WiFi vouchers (PATCH /api/approval-requests/[id], reject). */
async function expireApprovalRequest(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "approval_requests", "id, status, approval_type, entity_type, entity_id, entity_reference, requested_by, metadata, expires_at", t.id);
  if (!r) return skip("No longer exists");
  if (r.status !== "pending") return ALREADY;
  const type = s(r.approval_type);
  const entity = s(r.entity_type);
  if (type === "comp_request" || type === "voucher_replacement") return skip("Never lapses: it has its own 24-hour deadline");
  if (r.expires_at && new Date(String(r.expires_at)).getTime() < Date.now()) return skip("Its own deadline has already passed");
  const escalation = entity === "contract" && (type === "escalation_reduction" || type === "escalation_waiver");
  const wifi = entity === "unifi_adhoc_voucher" || entity === "ruijie_adhoc_voucher";
  if (!escalation && !wifi) return skip(`Needs a person: unknown approval type "${type}"`);
  if (ctx.dryRun) return WOULD;

  const res = await ctx.admin
    .from("approval_requests")
    .update({ status: "rejected", acted_by: null, acted_at: ctx.now, rejection_reason: EXPIRY_REASON })
    .eq("id", t.id)
    .eq("status", "pending")
    .select("id");
  if (!changed(res, "approval_requests")) return ALREADY;

  if (escalation) {
    // Re-prices the renewal back to the default rate and tells the requester, exactly as a person's reject does.
    await applyEscalationReject(ctx.admin, r as unknown as Parameters<typeof applyEscalationReject>[1], { actorName: EXPIRY_ACTOR_NAME, reason: EXPIRY_REASON });
  } else {
    const meta = (r.metadata ?? {}) as Row;
    await tell({
      requesterId: s(r.requested_by) || null,
      thing: "WiFi voucher request",
      reference: String(meta.note || meta.location_name || "ad hoc voucher"),
      type: "adhoc_voucher_rejected",
      url: "/vouchers",
      entityType: "approval_request",
      entityId: t.id,
    });
  }
  await audit(ctx, "approval_request", t.id, "update", { status: { old: "pending", new: "rejected" }, rejection_reason: { old: null, new: EXPIRY_REASON } });
  return done(escalation ? "renewal back on the default rate" : undefined);
}

/** PATCH /api/procurement/bills/[id], reject. Electricity-linked bills lapse with their electricity bill instead. */
async function expireVendorBill(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "vendor_bills", "id, approval_status, electricity_bill_id, bill_number, created_by", t.id);
  if (!r) return skip("No longer exists");
  if (r.approval_status !== "pending") return ALREADY;
  if (r.electricity_bill_id) {
    // Normally it lapses with its electricity bill, whose reject also rejects this bill. Once that bill has moved
    // past draft it never lapses, so say so instead of promising a lapse that will not come.
    const elec = await readOne(ctx.admin, "electricity_bills", "id, status, rejected_at", s(r.electricity_bill_id));
    const elecWaiting = elec && elec.status === "draft" && !elec.rejected_at;
    return skip(elecWaiting
      ? "Lapses with its electricity bill, whose reject also rejects this bill"
      : `Needs a person: its electricity bill is already ${elec ? s(elec.status, "decided") : "gone"}, so reject or approve it by hand`);
  }
  if (ctx.dryRun) return WOULD;

  const res = await ctx.admin
    .from("vendor_bills")
    .update({ approval_status: "rejected", approved_by: null, approved_at: ctx.now, rejection_reason: EXPIRY_REASON, rejection_outcome: null })
    .eq("id", t.id)
    .eq("approval_status", "pending")
    .select("id");
  if (!changed(res, "vendor_bills")) return ALREADY;

  await tell({
    requesterId: s(r.created_by) || null,
    thing: "Vendor bill",
    reference: s(r.bill_number, "bill"),
    type: "vendor_bill_rejected",
    url: `/procurement/bills/${t.id}`,
    entityType: "vendor_bill",
    entityId: t.id,
  });
  await audit(ctx, "vendor_bill", t.id, "update", { approval_status: { old: "pending", new: "rejected" }, rejection_reason: { old: null, new: EXPIRY_REASON } });
  return done();
}

/** PATCH /api/procurement/requests/[id], reject. Covers material requests and task spends. */
async function expirePurchaseRequest(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "purchase_requests", "*", t.id);
  if (!r) return skip("No longer exists");
  if (r.status !== "submitted") return ALREADY;
  // The route refuses to reject these too: a record of money already paid is answered on its ticket.
  if (r.spend_paid_on) return skip("Needs a person: a record of a past payment is confirmed on its ticket, not rejected");
  if (ctx.dryRun) return WOULD;

  const res = await ctx.admin
    .from("purchase_requests")
    .update({ status: "rejected", approved_by: null, approved_at: ctx.now, rejection_reason: EXPIRY_REASON })
    .eq("id", t.id)
    .eq("status", "submitted")
    .select("id");
  if (!changed(res, "purchase_requests")) return ALREADY;

  await audit(ctx, "purchase_request", t.id, "update", { status: { old: "submitted", new: "rejected" }, rejection_reason: { old: null, new: EXPIRY_REASON } });
  if (r.facility_issue_id) {
    await recordSpendDecision(
      { facility_issue_id: String(r.facility_issue_id), requested_by: String(r.requested_by), pr_number: s(r.pr_number, "MR"), total_estimated_amount: Number(r.total_estimated_amount ?? 0) },
      { approved: false, poRequired: false, reason: EXPIRY_REASON, decidedBy: null, actorLabel: EXPIRY_ACTOR_NAME },
    );
  } else {
    await tell({
      requesterId: s(r.requested_by) || null,
      thing: "Material request",
      reference: s(r.pr_number, "MR"),
      type: "material_request_rejected",
      url: `/procurement/requests/${t.id}`,
      entityType: "purchase_request",
      entityId: t.id,
    });
  }
  return done();
}

/** PATCH /api/procurement/orders/[id], reject_advance (00829 columns). */
async function expirePoAdvance(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "purchase_orders", "id, advance_approval_status, ordered_by, po_number", t.id);
  if (!r) return skip("No longer exists");
  if (r.advance_approval_status !== "pending_review") return ALREADY;
  if (ctx.dryRun) return WOULD;

  const res = await ctx.admin
    .from("purchase_orders")
    .update({ advance_approval_status: "rejected", advance_rejection_reason: EXPIRY_REASON, advance_rejected_at: ctx.now, advance_rejected_by: null })
    .eq("id", t.id)
    .eq("advance_approval_status", "pending_review")
    .select("id");
  if (!changed(res, "purchase_orders")) return ALREADY;

  await audit(ctx, "purchase_order", t.id, "update", { advance_approval_status: { old: "pending_review", new: "rejected" }, advance_rejection_reason: { old: null, new: EXPIRY_REASON } });
  await tell({
    requesterId: s(r.ordered_by) || null,
    thing: "PO advance",
    reference: s(r.po_number, "PO"),
    type: "po_advance_rejected",
    url: `/procurement/orders/${t.id}`,
    entityType: "purchase_order",
    entityId: t.id,
  });
  return done();
}

/** PATCH /api/procurement/transfers/[id], reject: back to draft with the reason in approver_notes. */
async function expireStockTransfer(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "stock_transfers", "id, status, initiated_by, transfer_number", t.id);
  if (!r) return skip("No longer exists");
  if (r.status !== "pending_approval") return ALREADY;
  if (ctx.dryRun) return WOULD;

  const res = await ctx.admin
    .from("stock_transfers")
    .update({ status: "draft", approver_notes: EXPIRY_REASON })
    .eq("id", t.id)
    .eq("status", "pending_approval")
    .select("id");
  if (!changed(res, "stock_transfers")) return ALREADY;

  await audit(ctx, "stock_transfer", t.id, "update", { status: { old: "pending_approval", new: "draft" }, rejection_notes: { old: null, new: EXPIRY_REASON } });
  await tell({
    requesterId: s(r.initiated_by) || null,
    thing: "Stock transfer",
    reference: s(r.transfer_number, "transfer"),
    nextStep: "It is back in draft.",
    type: "transfer_rejected",
    url: `/procurement/transfers/${t.id}`,
    entityType: "stock_transfer",
    entityId: t.id,
  });
  return done();
}

/** POST /api/electricity-bills/[id]/reject, through the same shared function. Also rejects its pending payable. */
async function expireElectricityBill(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "electricity_bills", ELECTRICITY_REJECT_SELECT, t.id);
  if (!r) return skip("No longer exists");
  if (r.bill_side !== "landlord") return skip("Not a landlord bill");
  if (r.status !== "draft" || r.rejected_at) return ALREADY;
  if (ctx.dryRun) return WOULD;

  const out = await rejectElectricityBill(ctx.admin, r as unknown as Parameters<typeof rejectElectricityBill>[1], { actorId: null, auditBy: EXPIRY_AUDIT_ACTOR, reason: EXPIRY_REASON });
  if (!out.updated) return ALREADY;
  return done(out.payableRejected ? "its vendor bill was rejected with it" : undefined);
}

/** PATCH /api/payroll/leaves/[id] with status rejected. */
async function expireLeave(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "employee_leave_requests", "id, status, leave_type, from_date, employee:employees(full_name, crm_user_id)", t.id);
  if (!r) return skip("No longer exists");
  if (r.status !== "pending") return ALREADY;
  if (ctx.dryRun) return WOULD;

  const res = await ctx.admin
    .from("employee_leave_requests")
    .update({ status: "rejected", review_note: EXPIRY_REASON, reviewed_by: null, reviewed_at: ctx.now, updated_at: ctx.now })
    .eq("id", t.id)
    .eq("status", "pending")
    .select("id");
  if (!changed(res, "employee_leave_requests")) return ALREADY;

  const emp = one(r.employee);
  await tell({
    requesterId: s(emp?.crm_user_id) || null,
    thing: "Leave",
    reference: `${String(r.leave_type ?? "").toUpperCase()} from ${r.from_date ? formatDate(String(r.from_date)) : "?"}`,
    type: "leave_rejected",
    url: "/payroll/leaves",
    entityType: "leave_request",
    entityId: t.id,
  });
  await audit(ctx, "leave_request", t.id, "update", { status: { old: "pending", new: "rejected" }, review_note: { old: null, new: EXPIRY_REASON } });
  return done();
}

/**
 * PATCH /api/petty-cash/requests/[id], reject. The route also writes a
 * petty_cash_approvals row, but its approver_id is NOT NULL and there is no
 * system user, so the expiry leaves that history row out.
 */
async function expirePettyRequest(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "petty_cash_requests", "id, status, created_by, request_number", t.id);
  if (!r) return skip("No longer exists");
  if (r.status !== "pending") return ALREADY;
  if (ctx.dryRun) return WOULD;

  const res = await ctx.admin
    .from("petty_cash_requests")
    .update({ status: "rejected", approved_by: null, approved_at: ctx.now, rejection_note: EXPIRY_REASON })
    .eq("id", t.id)
    .eq("status", "pending")
    .select("id");
  if (!changed(res, "petty_cash_requests")) return ALREADY;

  await audit(ctx, "pc_request", t.id, "update", { status: { old: "pending", new: "rejected" }, rejection_note: { old: null, new: EXPIRY_REASON } });
  await tell({
    requesterId: s(r.created_by) || null,
    thing: "Petty cash fund request",
    reference: s(r.request_number, "request"),
    type: "petty_cash_request_rejected",
    url: "/petty-cash?tab=requests",
    entityType: "pc_request",
    entityId: t.id,
  });
  return done("no approval-history row (needs a user)");
}

/**
 * PATCH /api/petty-cash/entries/[id], reject. The route goes through
 * pc_reject_entry, which also inserts a petty_cash_approvals row whose
 * approver_id is NOT NULL; with no system user the expiry makes the same status
 * change directly, guarded on the stage it read. A resubmit then restarts at the
 * manager stage (no recorded rejecting level).
 */
async function expirePettyEntry(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "petty_cash_entries", "id, status, submitted_by, entry_number", t.id);
  if (!r) return skip("No longer exists");
  const stage = s(r.status);
  if (stage !== "pending_manager" && stage !== "pending_admin") return ALREADY;
  if (ctx.dryRun) return WOULD;

  const res = await ctx.admin
    .from("petty_cash_entries")
    .update({ status: "rejected", rejection_note: EXPIRY_REASON })
    .eq("id", t.id)
    .eq("status", stage)
    .select("id");
  if (!changed(res, "petty_cash_entries")) return ALREADY;

  await audit(ctx, "pc_entry", t.id, "update", { status: { old: stage, new: "rejected" } });
  await tell({
    requesterId: s(r.submitted_by) || null,
    thing: "Petty cash expense",
    reference: s(r.entry_number, "expense"),
    type: "petty_cash_rejected",
    url: "/petty-cash?tab=entries",
    entityType: "pc_entry",
    entityId: t.id,
  });
  return done("no approval-history row (needs a user)");
}

/** PATCH /api/refund-requests/[id]/reject: the payment is now kept, so the booking needs a GST invoice. */
async function expireRefund(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "refund_requests", "id, status, booking_id, requested_by, bookings(booking_number)", t.id);
  if (!r) return skip("No longer exists");
  if (r.status !== "pending_approval") return ALREADY;
  if (ctx.dryRun) return WOULD;

  const res = await ctx.admin
    .from("refund_requests")
    .update({ status: "rejected", rejected_reason: EXPIRY_REASON, rejected_by: null, rejected_at: ctx.now })
    .eq("id", t.id)
    .eq("status", "pending_approval")
    .select("id");
  if (!changed(res, "refund_requests")) return ALREADY;

  const bookingId = String(r.booking_id);
  const { error: bErr } = await ctx.admin.from("bookings").update({ gst_invoice_required: true }).eq("id", bookingId);
  if (bErr) throw new Error(`refund expired, but marking the booking for a GST invoice failed: ${bErr.message}`);

  await audit(ctx, "refund_request", t.id, "update", { status: { old: "pending_approval", new: "rejected" }, rejected_reason: { old: null, new: EXPIRY_REASON } });
  await audit(ctx, "booking", bookingId, "update", { gst_invoice_required: { old: false, new: true }, reason: { old: null, new: `Refund request rejected (#${t.id})` } });
  await tell({
    requesterId: s(r.requested_by) || null,
    thing: "Refund",
    reference: s(one(r.bookings)?.booking_number, "booking"),
    type: "refund_request_rejected",
    url: `/bookings/${bookingId}`,
    entityType: "refund_request",
    entityId: t.id,
  });
  return done("booking marked as needing a GST invoice");
}

/** POST /api/exit-settlements/[id]/return, through the same shared function (the 00773 trigger rejects a reserved deposit transfer). */
async function expireExitSettlement(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const loaded = await loadSettlementForAction(ctx.admin, t.id);
  if (!loaded) return skip("No longer exists");
  if (loaded.settlement.status !== "pending_approval") return ALREADY;
  if (ctx.dryRun) return WOULD;

  const returned = await returnExitSettlement(ctx.admin, loaded, { actorId: null, auditBy: EXPIRY_AUDIT_ACTOR, reason: EXPIRY_REASON });
  if (!returned) return ALREADY;
  return done(Number(loaded.settlement.transfer_amount) > 0 ? "returned; its deposit transfer was rejected with it" : "returned for changes");
}

/** POST /api/contracts/[id]/exit/steps, return_claims: the claims go back to the floor. */
async function expireExitClaims(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "contract_exits", "id, contract_id, status, claims_submitted_at, claims_submitted_by, claims_approved_at, contracts(contract_number)", t.id);
  if (!r) return skip("No longer exists");
  if (r.status !== "completed" || !r.claims_submitted_at || r.claims_approved_at) return ALREADY;
  // The route refuses once the exit is sent for refund approval: its steps are locked.
  if (await getLiveSettlement(ctx.admin, t.id)) return skip("Needs a person: the exit is already with refund approval, so its steps are locked");
  if (ctx.dryRun) return WOULD;

  const contractId = String(r.contract_id);
  const res = await ctx.admin
    .from("contract_exits")
    .update({
      claims_submitted_at: null, claims_submitted_by: null, inspection_done_at: null, inspection_done_by: null,
      claims_returned_at: ctx.now, claims_returned_by: null, claims_return_reason: EXPIRY_REASON, updated_at: ctx.now,
    })
    .eq("id", t.id)
    .is("claims_approved_at", null)
    .not("claims_submitted_at", "is", null)
    .select("id");
  if (!changed(res, "contract_exits")) return ALREADY;

  await audit(ctx, "contract", contractId, "exit_claims_returned", { reason: { old: null, new: EXPIRY_REASON } });
  await tell({
    requesterId: s(r.claims_submitted_by) || null,
    thing: "Exit claims",
    reference: s(one(r.contracts)?.contract_number, "contract"),
    verb: "sent back",
    type: "exit_claims_returned",
    url: `/contracts/${contractId}/exit`,
    entityType: "contract",
    entityId: contractId,
  });
  return done();
}

/**
 * PATCH /api/contracts/[id]/deposit-adjustments/[adjustmentId], reject. The
 * route calls reject_deposit_adjustment; that function's only extras over this
 * guarded update are a row lock and a role check on a non-null actor, so the
 * expiry writes the same fields directly rather than lean on how it treats a null actor.
 */
async function expireDepositAdjustment(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "deposit_adjustments", "id, status, contract_id, requested_by, statement:billing_statements(statement_number), contract:contracts!deposit_adjustments_contract_id_fkey(contract_number)", t.id);
  if (!r) return skip("No longer exists");
  if (r.status !== "pending_approval") return ALREADY;
  if (ctx.dryRun) return WOULD;

  const res = await ctx.admin
    .from("deposit_adjustments")
    .update({ status: "rejected", rejected_by: null, rejected_at: ctx.now, rejection_reason: EXPIRY_REASON, updated_at: ctx.now })
    .eq("id", t.id)
    .eq("status", "pending_approval")
    .select("id");
  if (!changed(res, "deposit_adjustments")) return ALREADY;

  const contractId = String(r.contract_id);
  await audit(ctx, "deposit_adjustment", t.id, "deposit_adjustment_rejected", { status: { old: "pending_approval", new: "rejected" }, reason: { old: null, new: EXPIRY_REASON } });
  await tell({
    requesterId: s(r.requested_by) || null,
    thing: "Deposit adjustment",
    reference: s(one(r.statement)?.statement_number) || s(one(r.contract)?.contract_number, "contract"),
    type: "deposit_adjustment_rejected",
    url: `/contracts/${contractId}`,
    entityType: "contract",
    entityId: contractId,
  });
  return done();
}

/** PATCH /api/contracts/[id]/moratoriums/[moratoriumId], reject. */
async function expireMoratorium(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "contract_billing_moratoriums", "id, status, contract_id, requested_by, moratorium_month, contracts(contract_number)", t.id);
  if (!r) return skip("No longer exists");
  if (r.status !== "pending") return ALREADY;
  if (ctx.dryRun) return WOULD;

  const res = await ctx.admin
    .from("contract_billing_moratoriums")
    .update({ status: "rejected", authorized_by: null, authorized_at: ctx.now, authorization_note: EXPIRY_REASON })
    .eq("id", t.id)
    .eq("status", "pending")
    .select("id");
  if (!changed(res, "contract_billing_moratoriums")) return ALREADY;

  const contractId = String(r.contract_id);
  await audit(ctx, "contract_billing_moratorium", t.id, "moratorium_rejected", { status: { old: "pending", new: "rejected" }, note: { old: null, new: EXPIRY_REASON } });
  const month = r.moratorium_month
    ? new Date(`${String(r.moratorium_month)}T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" })
    : "";
  await tell({
    requesterId: s(r.requested_by) || null,
    thing: "Billing moratorium",
    reference: [s(one(r.contracts)?.contract_number, "contract"), month].filter(Boolean).join(" · "),
    type: "moratorium_rejected",
    url: `/contracts/${contractId}`,
    entityType: "contract",
    entityId: contractId,
  });
  return done();
}

/** PATCH /api/contracts/[id]/addenda/[aid], send_back: back to changes_requested. */
async function expireAddendum(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "contract_addenda", "id, status, contract_id, addendum_number, created_by", t.id);
  if (!r) return skip("No longer exists");
  if (r.status !== "pending_approval") return ALREADY;
  if (ctx.dryRun) return WOULD;

  const res = await ctx.admin
    .from("contract_addenda")
    .update({ status: "changes_requested", decided_by: null, decided_at: ctx.now, decision_note: EXPIRY_REASON, updated_at: ctx.now })
    .eq("id", t.id)
    .eq("status", "pending_approval")
    .select("id");
  if (!changed(res, "contract_addenda")) return ALREADY;

  const contractId = String(r.contract_id);
  await audit(ctx, "contract", contractId, "update", { addendum_action: { old: null, new: `ADD-${r.addendum_number} sent back` } });
  await tell({
    requesterId: s(r.created_by) || null,
    thing: "Addendum",
    reference: `ADD-${r.addendum_number}`,
    verb: "sent back",
    type: "addendum_sent_back",
    url: `/contracts/${contractId}`,
    entityType: "contract",
    entityId: contractId,
  });
  return done();
}

/** PATCH /api/cases/[id]/addenda/[aid], send_back (VO name / entity change). The route sends no notice; the expiry does. */
async function expireCaseAddendum(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "case_addenda", "id, status, case_id, addendum_number, created_by, cases(case_number)", t.id);
  if (!r) return skip("No longer exists");
  if (r.status !== "pending_approval") return ALREADY;
  if (ctx.dryRun) return WOULD;

  const res = await ctx.admin
    .from("case_addenda")
    .update({ status: "changes_requested", decided_by: null, decided_at: ctx.now, decision_note: EXPIRY_REASON, updated_at: ctx.now })
    .eq("id", t.id)
    .eq("status", "pending_approval")
    .select("id");
  if (!changed(res, "case_addenda")) return ALREADY;

  const caseId = String(r.case_id);
  await audit(ctx, "case", caseId, "update", { addendum_action: { old: null, new: `ADD-${r.addendum_number} sent back` } });
  await tell({
    requesterId: s(r.created_by) || null,
    thing: "VO addendum",
    reference: caseAddendumReference(s(one(r.cases)?.case_number), Number(r.addendum_number ?? 0)),
    verb: "sent back",
    type: "case_addendum_sent_back",
    url: `/cases/${caseId}`,
    entityType: "case",
    entityId: caseId,
  });
  return done();
}

/** POST /api/rent-management/leases/[id]/payments/[paymentId]/cancel: pending or on hold becomes cancelled. Raised by the system, so nobody to tell. */
async function expireRentPayment(ctx: Ctx, t: ExpiryTarget): Promise<ExpireOutcome> {
  const r = await readOne(ctx.admin, "lease_payments", "id, status", t.id);
  if (!r) return skip("No longer exists");
  const from = s(r.status);
  if (from !== "pending" && from !== "on_hold") return ALREADY;
  if (ctx.dryRun) return WOULD;

  const res = await ctx.admin
    .from("lease_payments")
    .update({ status: "cancelled", cancelled_reason: EXPIRY_REASON, cancelled_by: null, cancelled_at: ctx.now })
    .eq("id", t.id)
    .eq("status", from)
    .select("id");
  if (!changed(res, "lease_payments")) return ALREADY;

  await audit(ctx, "lease_payment", t.id, "update", { status: { old: from, new: "cancelled" }, cancelled_reason: { old: null, new: EXPIRY_REASON } });
  return done(from === "on_hold" ? "was on hold" : undefined);
}

const EXPIRE: Record<ExpirableKind, (ctx: Ctx, t: ExpiryTarget) => Promise<ExpireOutcome>> = {
  approval_request: expireApprovalRequest,
  vendor_bill: expireVendorBill,
  material_request: expirePurchaseRequest,
  task_spend: expirePurchaseRequest,
  po_advance: expirePoAdvance,
  stock_transfer: expireStockTransfer,
  electricity_bill: expireElectricityBill,
  leave: expireLeave,
  petty_request: expirePettyRequest,
  petty_entry: expirePettyEntry,
  refund: expireRefund,
  exit_settlement: expireExitSettlement,
  exit_claims: expireExitClaims,
  deposit_adjustment: expireDepositAdjustment,
  moratorium: expireMoratorium,
  addendum: expireAddendum,
  case_addendum: expireCaseAddendum,
  rent_payment: expireRentPayment,
};

/**
 * Expires everything the dry run shows as lapsed today (at most
 * MAX_EXPIRIES_PER_RUN, oldest first). dryRun reads each item and reports what
 * would happen without writing. One item failing never stops the rest.
 * The caller checks the switch (approval_expiry_enabled) first.
 */
export async function runApprovalExpiry(admin: SupabaseClient, opts: { dryRun: boolean; now?: number; max?: number }): Promise<ExpiryRunResult & { failed_kinds: string[] }> {
  const started = Date.now();
  const now = opts.now ?? started;
  const report = await loadExpiryDryRun(admin, SYSTEM_VIEWER, now);
  const plan = planExpiryRun(report.lapseToday, now, opts.max ?? MAX_EXPIRIES_PER_RUN);
  const result = emptyResult(opts.dryRun);
  result.due = plan.due;
  result.skipped.push(...plan.skipped);
  result.left_for_next_run = plan.over_cap;

  const ctx: Ctx = { admin, dryRun: opts.dryRun, now: new Date(now).toISOString() };
  for (let i = 0; i < plan.run.length; i++) {
    if (Date.now() - started > TIME_BUDGET_MS) {
      result.left_for_next_run += plan.run.length - i;
      break;
    }
    const target = plan.run[i];
    try {
      const fn = EXPIRE[target.kind as ExpirableKind];
      recordOutcome(result, target, fn ? await fn(ctx, target) : skip(`Needs a person: no expiry for "${target.kind}"`));
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      console.error(`[approval-expiry] ${target.kind} ${target.id} failed:`, error);
      recordOutcome(result, target, { status: "failed", error });
    }
  }
  return { ...result, failed_kinds: report.failed_kinds };
}
