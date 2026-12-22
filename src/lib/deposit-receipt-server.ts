import type { SupabaseClient } from "@supabase/supabase-js";
import { logAudit } from "@/lib/audit";
import { instalmentErrorMessage } from "@/lib/deposit-instalments";
import { cancelRazorpayLink, syncContractDepositFromParts } from "@/lib/deposit-instalment-server";
import { sendPartEmail } from "@/lib/deposit-instalment-email-server";
import { uploadReceiptProof, type ReceiptInput } from "@/lib/receipt-input";

export type DepositReceiptResult =
  | { ok: false; error: string; status: number }
  | {
      ok: true;
      instalment_id: string;
      paid: number;
      required: number;
      balance: number;
      complete: boolean;
      withdrawn: number;
      receipt_emailed: boolean;
    };

/**
 * Records money received against a deposit that is not settled by this one
 * receipt, or that already has parts. With instalmentId it settles that open
 * ask for whatever arrived; without, it stands on its own. The deposit is
 * marked paid only when the receipts add up to it (record_deposit_receipt).
 */
export async function recordDepositReceipt(
  /** The signed-in user's client, for the proof upload. */
  userClient: SupabaseClient,
  admin: SupabaseClient,
  args: { proposalId: string; instalmentId: string | null; actorId: string; input: ReceiptInput },
): Promise<DepositReceiptResult> {
  const { proposalId, instalmentId, actorId, input } = args;

  const proof = await uploadReceiptProof(userClient, input.proof, `proposals/${proposalId}/deposit-receipt-proof`);

  const { data: res, error } = await admin.rpc("record_deposit_receipt", {
    p_proposal_id: proposalId,
    p_instalment_id: instalmentId,
    p_amount: input.amount,
    p_reference: input.reference,
    p_medium: input.medium,
    p_paid_at: input.receivedAt,
    p_screenshot: proof?.url ?? null,
    p_recorded_by: actorId,
    p_notes: input.notes,
  });
  if (error || !res?.success) {
    console.error("[deposit-receipt] record failed:", error?.message || res?.error);
    return { ok: false, error: instalmentErrorMessage(res?.error, { balance: res?.balance }), status: error ? 500 : 409 };
  }

  for (const linkId of (res.cancel_link_ids ?? []) as string[]) await cancelRazorpayLink(admin, linkId);

  // The proposal's own full-deposit link would now overcharge: withdraw it.
  const { data: proposal } = await admin
    .from("proposals")
    .select("deposit_razorpay_link_id, deposit_link_cancelled_at")
    .eq("id", proposalId)
    .maybeSingle();
  if (proposal?.deposit_razorpay_link_id && !proposal.deposit_link_cancelled_at) {
    await admin.from("proposals").update({
      deposit_link_cancelled_at: new Date().toISOString(),
      deposit_link_cancelled_by: actorId,
      deposit_link_cancel_reason: "Deposit is being collected in parts",
    }).eq("id", proposalId).is("deposit_link_cancelled_at", null);
    await cancelRazorpayLink(admin, proposal.deposit_razorpay_link_id);
  }

  void logAudit(admin, {
    entityType: "proposal",
    entityId: proposalId,
    action: "update",
    performedBy: actorId,
    changes: {
      deposit_part_paid: { old: null, new: { amount: input.amount, reference: input.reference, medium: input.medium, received_on: input.receivedDate } },
      deposit_total_paid: { old: null, new: res.paid },
      ...(res.complete ? { deposit_complete: { old: false, new: true } } : {}),
    },
  });

  // Last receipt in: a contract activated while the deposit was part-paid now holds the full deposit.
  if (res.complete) {
    const synced = await syncContractDepositFromParts(admin, proposalId).catch(() => ({ synced: false }));
    if (synced.synced) {
      void logAudit(admin, {
        entityType: "proposal", entityId: proposalId, action: "update", performedBy: actorId,
        changes: { contract_deposit_completed: { old: "pending", new: "paid" } },
      });
    }
  }

  // Confirm to the customer with the running breakup. Best effort: the money is
  // already recorded, so a failed email is logged (communications_log) only.
  const receipt = await sendPartEmail(admin, { instalmentId: res.instalment_id, kind: "received", sentBy: actorId }).catch(() => null);

  return {
    ok: true,
    instalment_id: res.instalment_id,
    paid: Number(res.paid),
    required: Number(res.required),
    balance: Number(res.balance),
    complete: !!res.complete,
    withdrawn: Number(res.withdrawn ?? 0),
    receipt_emailed: !!receipt?.ok,
  };
}
