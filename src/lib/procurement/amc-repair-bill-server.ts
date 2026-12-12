import { createAdminClient } from "@/lib/supabase/server";
import type { RepairBillRef } from "@/lib/procurement/amc-repair-bill";

/**
 * Repair bills per breakdown, status only (no amounts), so a floor manager who may not see
 * what a contract costs can still see how far a repair bill has got.
 * Any failure, such as the column not existing before its migration, returns nothing.
 */
export async function loadRepairBills(eventIds: string[]): Promise<Map<string, RepairBillRef[]>> {
  const out = new Map<string, RepairBillRef[]>();
  if (eventIds.length === 0) return out;
  const { data, error } = await createAdminClient()
    .from("vendor_bills")
    .select("id, bill_number, approval_status, payment_status, amc_event_id")
    .in("amc_event_id", eventIds);
  if (error) return out;
  for (const b of data ?? []) {
    const list = out.get(b.amc_event_id as string) ?? [];
    list.push({ id: b.id, bill_number: b.bill_number, approval_status: b.approval_status, payment_status: b.payment_status });
    out.set(b.amc_event_id as string, list);
  }
  return out;
}
