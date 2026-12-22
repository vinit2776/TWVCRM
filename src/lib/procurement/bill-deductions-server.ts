import type { SupabaseClient } from "@supabase/supabase-js";
import { logAudit } from "@/lib/audit";
import { sendPushToProcurementRoles } from "@/lib/push";
import { countStandingPayments } from "@/lib/procurement/bill-edit-server";
import {
  approvalAfterDeductionAdded,
  deductionAddLockReason,
  validateNewDeduction,
  type NewDeductionPayload,
} from "@/lib/procurement/bill-deductions";

/** Roles that may act on any bill; the bill's creator always may. Mirrors the bill documents route. */
export const DEDUCTION_ACT_ROLES = ["admin", "manager", "office_admin", "accounts"] as const;

export function canActOnBillDeductions(role: string, userId: string, createdBy: string | null): boolean {
  return (DEDUCTION_ACT_ROLES as readonly string[]).includes(role) || (!!createdBy && createdBy === userId);
}

export type AddDeductionResult =
  | { ok: true; id: string; approvalReset: boolean }
  | { ok: false; status: number; error: string };

/**
 * Claims a deduction on a bill (writes use the service role: the tables are SELECT-only for users).
 * Allowed until the first payment, even after approval — in which case the approval is reset so
 * the approver sees the claim before anything is paid. `admin` must be a service-role client.
 */
export async function addBillDeduction(
  admin: SupabaseClient,
  params: { billId: string; userId: string; input: NewDeductionPayload; notify?: boolean },
): Promise<AddDeductionResult> {
  const { billId, userId, input } = params;

  const { data: bill } = await admin
    .from("vendor_bills")
    .select("id, bill_number, approval_status, payment_status, cheque_signed_at")
    .eq("id", billId)
    .single();
  if (!bill) return { ok: false, status: 404, error: "Bill not found" };

  const lock = deductionAddLockReason({
    approvalStatus: bill.approval_status,
    standingPaymentCount: await countStandingPayments(admin, billId),
    paymentStatus: bill.payment_status,
    chequeSigned: !!bill.cheque_signed_at,
  });
  if (lock) return { ok: false, status: 409, error: lock };

  const invalid = validateNewDeduction({
    kind: input.kind,
    amount: input.claimed_amount,
    gst: input.claimed_gst,
    description: input.description,
  });
  if (invalid) return { ok: false, status: 400, error: invalid };

  const { data: row, error } = await admin
    .from("vendor_bill_deductions")
    .insert({
      bill_id: billId,
      kind: input.kind,
      reason: input.reason,
      description: input.description,
      claimed_amount: input.claimed_amount,
      claimed_gst: input.claimed_gst,
      credit_note_number: input.credit_note_number || null,
      credit_note_date: input.credit_note_date || null,
      added_by: userId,
    })
    .select("id")
    .single();
  if (error || !row) return { ok: false, status: 500, error: error?.message || "Failed to add the deduction" };

  if (input.files.length) {
    const { error: fileError } = await admin.from("vendor_bill_deduction_files").insert(
      input.files.map((f) => ({
        deduction_id: row.id,
        file_url: f.file_url,
        file_name: f.file_name,
        file_role: f.file_role,
        uploaded_by: userId,
      })),
    );
    if (fileError) {
      // Don't leave a claim whose proof silently vanished: undo it and say so.
      await admin.from("vendor_bill_deductions").delete().eq("id", row.id);
      return { ok: false, status: 500, error: `The proof files could not be saved (${fileError.message}). Nothing was added.` };
    }
  }

  // An approved bill goes back to the approver; accepted deductions stay accepted.
  const approvalReset = approvalAfterDeductionAdded(bill.approval_status) === "reset";
  if (approvalReset) {
    const { error: resetError } = await admin
      .from("vendor_bills")
      .update({
        approval_status: "pending",
        approved_by: null,
        approved_at: null,
        approval_code: null,
        approved_amount: null,
        approved_amount_note: null,
        approved_amount_reason: null,
        deduction_amount: 0,
        deduction_gst: 0,
        rejection_reason: null,
        rejection_outcome: null,
        payment_batch_type: null,
        payment_batch_date: null,
        payment_batch_assigned_by: null,
        payment_batch_assigned_at: null,
        payment_hold_status: "none",
      })
      .eq("id", billId)
      .eq("approval_status", "approved");
    if (resetError) {
      await admin.from("vendor_bill_deductions").delete().eq("id", row.id);
      return { ok: false, status: 500, error: `Could not send the bill back for approval (${resetError.message}). Nothing was added.` };
    }
  }

  logAudit(admin, {
    entityType: "vendor_bill",
    entityId: billId,
    action: "create",
    performedBy: userId,
    changes: {
      deduction_added: { old: null, new: `${input.kind} ₹${input.claimed_amount} (+GST ₹${input.claimed_gst})` },
      ...(approvalReset ? { approval_reset: { old: "approved", new: "pending — deduction added" } } : {}),
    },
  });

  if (params.notify !== false) {
    sendPushToProcurementRoles({
      title: approvalReset ? "Bill sent back for approval" : "Deduction added to a bill",
      body: `${bill.bill_number} — ${input.kind.replace("_", " ")} of ₹${input.claimed_amount.toLocaleString("en-IN")} claimed${approvalReset ? "; approve again before payment" : ""}`,
      url: `/procurement/bills/${billId}`,
      tag: `bill-approval-${billId}`,
    }).catch((err) => console.error("[push] deduction notification failed:", err));
  }

  return { ok: true, id: row.id, approvalReset };
}
