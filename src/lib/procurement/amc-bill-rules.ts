import type { SupabaseClient } from "@supabase/supabase-js";
import { DEAD_BILL_STATUSES_FILTER } from "@/lib/constants";
import { findDuplicateVendorBill } from "@/lib/electricity-bill-context-server";

export const AMC_INVOICE_NUMBER_REQUIRED = "Enter the vendor's invoice number. It is required on every AMC and repair bill";

/** A contract invoice (service PO) or a repair bill for a breakdown. A person approves every one. */
export function isAmcOrRepairBill(i: { poType?: string | null; amcEventId?: string | null }): boolean {
  return i.poType === "service" || !!i.amcEventId;
}

export type AmcBillCheck = { ok: true } | { ok: false; error: string; status: number };

/**
 * The vendor's invoice number must be there and must not be on another live bill of
 * theirs, ignoring case, spaces and punctuation.
 */
export async function checkAmcInvoiceNumber(
  admin: SupabaseClient,
  i: { vendorId: string; invoiceNumber: string | null | undefined; excludeBillId?: string },
): Promise<AmcBillCheck> {
  if (!i.invoiceNumber?.replace(/[^a-z0-9]/gi, "")) {
    return { ok: false, error: AMC_INVOICE_NUMBER_REQUIRED, status: 422 };
  }
  const dup = await findDuplicateVendorBill(admin, i.vendorId, i.invoiceNumber, i.excludeBillId);
  if (!dup) return { ok: true };
  return {
    ok: false,
    error: `Invoice number "${dup.invoice_number}" already exists for this vendor (${dup.bill_number}, ${dup.approval_status}). Open it instead of recording it again.`,
    status: 409,
  };
}

/**
 * Run before a rejected bill goes back for approval. While it was rejected its payment
 * was free, so another bill may have taken it.
 */
export async function checkAmcBillReopen(
  admin: SupabaseClient,
  bill: { id: string; po_id: string | null; service_report_id: string | null; amc_event_id?: string | null },
): Promise<AmcBillCheck> {
  const taken = (error: string): AmcBillCheck => ({ ok: false, error, status: 409 });
  const otherLiveBills = async (column: "po_id" | "service_report_id" | "amc_event_id", value: string) => {
    const { count, error } = await admin
      .from("vendor_bills")
      .select("id", { count: "exact", head: true })
      .eq(column, value)
      .neq("id", bill.id)
      .not("approval_status", "in", DEAD_BILL_STATUSES_FILTER);
    if (error) throw new Error(error.message);
    return count ?? 0;
  };

  if (bill.amc_event_id) {
    const { data: ev, error } = await admin
      .from("amc_service_events")
      .select("cover_status, voided_at")
      .eq("id", bill.amc_event_id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!ev || ev.voided_at || ev.cover_status !== "not_covered") {
      return taken("This breakdown can no longer take a repair bill. Upload a new bill if it is still needed.");
    }
    if (await otherLiveBills("amc_event_id", bill.amc_event_id)) {
      return taken("This breakdown already has another repair bill. This one stays rejected.");
    }
  }

  if (!bill.po_id) return { ok: true };
  const { data: po, error: poError } = await admin
    .from("purchase_orders")
    .select("po_type, status, cycle_count, amc_terminated_at")
    .eq("id", bill.po_id)
    .maybeSingle();
  if (poError) throw new Error(poError.message);
  if (!po || po.po_type !== "service") return { ok: true };

  if (po.status === "cancelled") return taken("This purchase order is cancelled.");
  if (po.amc_terminated_at) return taken("This AMC contract has been ended. This bill stays rejected.");
  if (bill.service_report_id && (await otherLiveBills("service_report_id", bill.service_report_id))) {
    return taken("Another invoice has been uploaded for this service report. This one stays rejected.");
  }
  const cycles = Number(po.cycle_count ?? 0);
  if (cycles > 0 && (await otherLiveBills("po_id", bill.po_id)) >= cycles) {
    return taken(`All ${cycles} payment${cycles > 1 ? "s" : ""} on this contract already have an invoice. This one stays rejected.`);
  }
  return { ok: true };
}
