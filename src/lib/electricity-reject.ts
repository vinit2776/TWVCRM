import type { SupabaseClient } from "@supabase/supabase-js";
import { logAudit } from "@/lib/audit";
import { createNotification } from "@/lib/in-app-notifications";

/** The landlord bill fields the reject reads (the route selects exactly these). */
export interface ElectricityRejectBill {
  id: string;
  bill_month: number | string | null;
  bill_year: number | string | null;
  vendor_bill_id: string | null;
  created_by: string | null;
  locations?: { name?: string } | { name?: string }[] | null;
}

export const ELECTRICITY_REJECT_SELECT = "id, bill_side, status, rejected_at, bill_month, bill_year, vendor_bill_id, created_by, locations(name)";

/**
 * Rejects a landlord electricity bill that is still a waiting draft: marks it
 * rejected with the reason, rejects its linked payable while that is still
 * pending, writes the audit and tells the creator.
 *
 * Shared by POST /api/electricity-bills/[id]/reject (a person) and the 14-day
 * approval expiry (actorId null, auditBy "auto-expiry"). The caller checks the
 * bill is a landlord draft first. Returns updated false when the bill was
 * decided in the meantime; nothing else is written then.
 */
export async function rejectElectricityBill(
  supabase: SupabaseClient,
  bill: ElectricityRejectBill,
  opts: { actorId: string | null; auditBy: string; reason: string; silent?: boolean },
): Promise<{ updated: false } | { updated: true; payableRejected: boolean }> {
  const { reason } = opts;
  const now = new Date().toISOString();
  const { data: updated, error } = await supabase
    .from("electricity_bills")
    .update({ rejection_reason: reason, rejected_at: now, rejected_by: opts.actorId })
    .eq("id", bill.id)
    .eq("status", "draft")
    .is("rejected_at", null)
    .select("id")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!updated) return { updated: false };

  // The payable made with this bill goes with it, only while it is still waiting.
  let payableRejected = false;
  if (bill.vendor_bill_id) {
    const { data: vb } = await supabase
      .from("vendor_bills")
      .update({ approval_status: "rejected", rejection_reason: `Electricity bill rejected: ${reason}`, rejection_outcome: null })
      .eq("id", bill.vendor_bill_id)
      .eq("approval_status", "pending")
      .select("id")
      .maybeSingle();
    payableRejected = !!vb;
  }

  await logAudit(supabase, {
    entityType: "electricity_bill",
    entityId: bill.id,
    action: "update",
    performedBy: opts.auditBy,
    changes: {
      rejected_at: { old: null, new: now },
      rejection_reason: { old: null, new: reason },
      ...(payableRejected ? { vendor_bill_rejected: { old: null, new: bill.vendor_bill_id } } : {}),
    },
  });

  if (!opts.silent && bill.created_by && bill.created_by !== opts.actorId) {
    const loc = (Array.isArray(bill.locations) ? bill.locations[0] : bill.locations) as { name?: string } | null;
    await createNotification({
      userId: bill.created_by,
      type: "electricity_bill_rejected",
      title: `Electricity bill for ${loc?.name ?? "a location"} (${bill.bill_month}/${bill.bill_year}) was rejected`,
      body: `${reason}. Fix it and send it for approval again.`,
      url: "/procurement/electricity",
      entityType: "electricity_bill",
      entityId: bill.id,
    }).catch((e) => console.error("[electricity reject] notify failed", e instanceof Error ? e.message : e));
  }

  return { updated: true, payableRejected };
}
