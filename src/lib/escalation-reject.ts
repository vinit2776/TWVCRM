import type { SupabaseClient } from "@supabase/supabase-js";
import { carryItemsAtFee } from "@/lib/escalation-cycle";
import { lastCycleFee, syncCyclePhases } from "@/lib/escalation-cycle-server";
import { createNotification } from "@/lib/in-app-notifications";

/** The approval request fields the escalation reject reads. */
export interface EscalationRejectRequest {
  approval_type: string;
  entity_id: string;
  entity_reference?: string | null;
  requested_by?: string | null;
  metadata?: { parent_escalation_percentage?: number | null } & Record<string, unknown> | null;
}

/**
 * What rejecting a renewal escalation request does to its contract: marks the
 * escalation rejected, puts the renewal back on the default rate (or the
 * parent's last stepped fee), and tells whoever asked.
 *
 * Shared by PATCH /api/approval-requests/[id] (a person rejects) and the
 * 14-day approval expiry (actorName "Auto-expiry"). The caller has already
 * moved the approval request itself to rejected.
 */
export async function applyEscalationReject(
  admin: SupabaseClient,
  approvalReq: EscalationRejectRequest,
  opts: { actorName: string | null; reason: string | null | undefined; silent?: boolean },
): Promise<void> {
  const contractId = approvalReq.entity_id;

  await admin
    .from("contracts")
    .update({ escalation_approval_status: "rejected" })
    .eq("id", contractId);

  // For rejections, restore the default escalation rate on the contract
  if (approvalReq.approval_type === "escalation_reduction" || approvalReq.approval_type === "escalation_waiver") {
    const meta = approvalReq.metadata || {};
    const defaultPct = meta.parent_escalation_percentage ?? 10;

    // Fetch contract with parent items to recalculate
    const { data: contract } = await admin
      .from("contracts")
      .select("*, parent:contracts!contracts_parent_contract_id_fkey(id, items, subtotal, seats, escalation_cycle_months)")
      .eq("id", contractId)
      .single();

    if (contract?.parent) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const parent = contract.parent as any;
      type Item = { description: string; quantity: number; unit_price: number; total: number; unit?: string };
      const parentRow = Array.isArray(parent) ? parent[0] : parent;
      const parentItems = ((parentRow?.items || []) as Item[]);
      const multiplier = 1 + defaultPct / 100;
      const roundToRupee = (n: number) => Math.round(n);

      // Stepped parent: back to its last stepped fee, with no extra step on top.
      const carriedFee = await lastCycleFee(admin, parentRow);
      const newItems: Item[] = carriedFee != null
        ? carryItemsAtFee(parentItems, Number(parentRow?.seats || 1), Number(contract.seats || 1), carriedFee)
        : parentItems.map((item) => {
            const newUnitPrice = roundToRupee(item.unit_price * multiplier);
            const newTotal = newUnitPrice * item.quantity;
            return { ...item, unit_price: newUnitPrice, total: newTotal };
          });

      const newSubtotal = newItems.reduce((sum, i) => sum + i.total, 0);
      const taxPercentage = Number(contract.tax_percentage || 18);
      const discountPercentage = Number(contract.discount_percentage || 0);
      const discountAmount = Math.round(newSubtotal * (discountPercentage / 100) * 100) / 100;
      const taxableAmount = newSubtotal - discountAmount;
      const taxAmount = Math.round(taxableAmount * (taxPercentage / 100) * 100) / 100;
      const totalAmount = taxableAmount + taxAmount;

      await admin
        .from("contracts")
        .update({
          items: newItems,
          subtotal: newSubtotal,
          tax_amount: taxAmount,
          discount_amount: discountAmount,
          total_amount: totalAmount,
          escalation_percentage: defaultPct,
          escalation_waived: false,
          escalation_waiver_reason: null,
          escalation_waived_by: null,
        })
        .eq("id", contractId);
      if (contract.escalation_cycle_months) await syncCyclePhases(admin, contractId);
    }

    // Tell the person who asked: the renewal can now go ahead at the
    // standard rate, or they can ask for a lower rate again.
    if (approvalReq.requested_by && !opts.silent) {
      const ref = String(approvalReq.entity_reference ?? "renewal");
      await createNotification({
        userId: approvalReq.requested_by,
        type: "escalation_rejected",
        title: `Lower escalation rejected — ${ref}`,
        body: `${opts.actorName} rejected it: ${String(opts.reason ?? "").trim()}. The renewal is back on the standard ${defaultPct}% rate and can be activated as is, or you can ask for a lower rate again.`,
        url: `/contracts/${contractId}`,
        entityType: "contract",
        entityId: contractId,
      }).catch((err) => console.error("[approval-requests] escalation reject notify failed:", err instanceof Error ? err.message : err));
    }
  }
}
