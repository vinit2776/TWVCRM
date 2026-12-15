import { SupabaseClient } from "@supabase/supabase-js";
import { logAudit } from "@/lib/audit";
import type { InvoiceCheckRecord } from "@/lib/procurement/invoice-check";

/** Price-tolerance columns (migration 00610). Only passed for a bill whose PO is flexible and the invoice went past the PO value. */
export interface ToleranceFacts {
  variance_amount: number;
  variance_percent: number;
  out_of_tolerance: boolean;
  tolerance_exception_reason: string | null;
}

export interface CreateVendorBillInput extends Partial<ToleranceFacts> {
  company_id: string;
  vendor_id: string;
  invoice_number?: string | null;
  invoice_date: string;
  due_date?: string | null;
  total_amount: number;
  gst_amount?: number;
  notes?: string | null;
  invoice_file_url?: string | null;
  /** Advisory invoice check made on the form (migration 00676). Only passed when a check ran. */
  invoice_check?: InvoiceCheckRecord | null;
  po_id?: string | null;
  service_report_id?: string | null;
  replaces_bill_id?: string | null;
  /** Approved task spend with no PO this bill pays (migration 00799). Only passed when set. */
  task_spend_pr_id?: string | null;
  /** Breakdown the AMC does not cover that this bill pays (migration 00819). Only passed when set. */
  amc_event_id?: string | null;
  electricity_bill_id?: string | null;
  // Electricity-provider bills only (migration 00587). Never passed for any other bill, so ordinary
  // bills never reference these columns and keep working whether or not the migration has run.
  location_id?: string | null;
  connection_id?: string | null;
  electricity_consumer_number?: string | null;
  electricity_printed_name?: string | null;
  amount_paid?: number;
  payment_status?: string;
  created_by: string;
}

export interface CreateVendorBillResult {
  id: string;
  bill_number: string;
}

export async function createVendorBill(
  supabase: SupabaseClient,
  input: CreateVendorBillInput
): Promise<CreateVendorBillResult> {
  // bill_number is generated atomically by the trg_generate_vendor_bill_number
  // DB trigger (00397_fix_vendor_bill_number_race.sql) — computing it here
  // via SELECT COUNT(*) raced under concurrent/double-submitted requests.
  const gstAmount = Math.round((input.gst_amount ?? 0) * 100) / 100;

  const { data: bill, error: billError } = await supabase
    .from("vendor_bills")
    .insert({
      company_id: input.company_id,
      po_id: input.po_id ?? null,
      vendor_id: input.vendor_id,
      invoice_number: input.invoice_number ?? null,
      invoice_date: input.invoice_date,
      due_date: input.due_date ?? null,
      total_amount: input.total_amount,
      gst_rate: 0,
      gst_amount: gstAmount,
      base_amount: input.total_amount,
      notes: input.notes ?? null,
      invoice_file_url: input.invoice_file_url ?? null,
      service_report_id: input.service_report_id ?? null,
      ...(input.invoice_check ? { invoice_check: input.invoice_check } : {}),
      electricity_bill_id: input.electricity_bill_id ?? null,
      ...(input.location_id
        ? {
            location_id: input.location_id,
            connection_id: input.connection_id ?? null,
            electricity_consumer_number: input.electricity_consumer_number ?? null,
            electricity_printed_name: input.electricity_printed_name ?? null,
          }
        : {}),
      ...(input.variance_amount !== undefined
        ? {
            variance_amount: input.variance_amount,
            variance_percent: input.variance_percent ?? null,
            out_of_tolerance: input.out_of_tolerance ?? false,
            tolerance_exception_reason: input.tolerance_exception_reason ?? null,
          }
        : {}),
      amount_paid: input.amount_paid ?? 0,
      payment_status: input.payment_status ?? "unpaid",
      approval_status: "pending",
      replaces_bill_id: input.replaces_bill_id ?? null,
      ...(input.task_spend_pr_id ? { task_spend_pr_id: input.task_spend_pr_id } : {}),
      ...(input.amc_event_id ? { amc_event_id: input.amc_event_id } : {}),
      created_by: input.created_by,
    })
    .select("id, bill_number")
    .single();

  if (billError) throw new Error(billError.message);

  // Update PO status to invoice_received for goods POs
  if (input.po_id && input.invoice_file_url) {
    const { data: linkedPo } = await supabase
      .from("purchase_orders")
      .select("po_type, status")
      .eq("id", input.po_id)
      .single();
    if (linkedPo?.po_type !== "service") {
      // Remember where the PO was so an admin withdrawing this bill can put it
      // back. Skipped when another bill already moved it (status is then an
      // invoice_* value and says nothing about receiving).
      if (linkedPo && !["invoice_received", "invoice_approved", "cancelled"].includes(linkedPo.status)) {
        await supabase.from("vendor_bills").update({ po_status_before_bill: linkedPo.status }).eq("id", bill.id);
      }
      await supabase
        .from("purchase_orders")
        .update({ status: "invoice_received" })
        .eq("id", input.po_id)
        .not("status", "eq", "cancelled");
    }
  }

  await logAudit(supabase, {
    entityType: "vendor_bill",
    entityId: bill.id,
    action: "create",
    performedBy: input.created_by,
    changes: {
      bill_number: { old: null, new: bill.bill_number },
      vendor_id: { old: null, new: input.vendor_id },
      po_id: { old: null, new: input.po_id ?? null },
      total_amount: { old: null, new: input.total_amount },
      invoice_file_uploaded: { old: null, new: !!input.invoice_file_url },
      ...(input.electricity_bill_id
        ? { electricity_bill_id: { old: null, new: input.electricity_bill_id } }
        : {}),
      ...(input.variance_amount !== undefined
        ? {
            variance_percent: { old: null, new: input.variance_percent ?? null },
            out_of_tolerance: { old: null, new: input.out_of_tolerance ?? false },
            ...(input.tolerance_exception_reason
              ? { tolerance_exception_reason: { old: null, new: input.tolerance_exception_reason } }
              : {}),
          }
        : {}),
    },
  });

  return { id: bill.id, bill_number: bill.bill_number };
}
