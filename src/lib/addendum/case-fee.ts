import type { SupabaseClient } from "@supabase/supabase-js";
import { adhocInvoiceTotal } from "@/lib/adhoc-invoice-total";
import { invoiceParty, type InvoiceCaseLike } from "@/lib/invoice-party";
import { logAudit } from "@/lib/audit";
import { CASE_ADDENDUM_FEE_GST_PERCENT, caseAddendumReference, type FeeFacts } from "@/lib/addendum/case-addendum";

// The name change fee is an ordinary ad-hoc proforma invoice on the case (the same table, INV- series, payment link, Report paid and
// accounts confirmation as every other ad-hoc invoice), so no second payment path exists. Only the link to the addendum is new.

const CASE_SELECT =
  "id, case_number, client_name, client_company_name, client_email, client_phone, " +
  "client_gst_number, aggregator_id, bill_to, " +
  "aggregator:aggregators!cases_aggregator_id_fkey(name, billing_method, primary_email, primary_phone, gst_number)";

interface AddendumFeeRow {
  id: string;
  case_id: string;
  addendum_number: number;
  fee_amount: number | string;
  fee_invoice_id: string | null;
}

export type RaiseFeeResult =
  | { ok: true; invoiceId: string; invoiceNumber: string | null; existing: boolean }
  | { ok: false; error: string };

/**
 * Raises the fee invoice for an addendum, or returns the one already raised. Safe to call twice: a second call never makes a
 * second invoice. The invoice is addressed to whoever the case bills today (the old party, because the change is not in
 * effect until Apply), and it is a draft until someone sends it.
 */
export async function raiseFeeInvoice(admin: SupabaseClient, a: AddendumFeeRow, actorId: string): Promise<RaiseFeeResult> {
  const fee = Number(a.fee_amount);
  if (!(fee > 0)) return { ok: false, error: "There is no fee to raise." };

  if (a.fee_invoice_id) {
    const { data: existing } = await admin.from("proforma_invoices").select("id, invoice_number, status").eq("id", a.fee_invoice_id).maybeSingle();
    if (existing && existing.status !== "cancelled") {
      return { ok: true, invoiceId: existing.id as string, invoiceNumber: (existing.invoice_number as string | null) ?? null, existing: true };
    }
  }

  const { data: caseRaw } = await admin.from("cases").select(CASE_SELECT).eq("id", a.case_id).maybeSingle();
  if (!caseRaw) return { ok: false, error: "Case not found" };
  const party = invoiceParty({ case: caseRaw as unknown as InvoiceCaseLike });
  if (!party || party.blocked) return { ok: false, error: party?.blocked ?? "Could not work out who to bill for this case." };

  const caseNumber = (caseRaw as unknown as { case_number: string }).case_number;
  const ref = caseAddendumReference(caseNumber, a.addendum_number);
  const title = `Name change fee, addendum ${ref}`;
  const subtotal = Math.round(fee * 100) / 100;
  const taxAmount = Math.round(subtotal * CASE_ADDENDUM_FEE_GST_PERCENT) / 100;
  const total = adhocInvoiceTotal(subtotal, taxAmount);
  const lineDescription = party.onBehalfOf ? `${title} — ${party.onBehalfOf}` : title;

  const { data: invoice, error } = await admin
    .from("proforma_invoices")
    .insert({
      case_id: a.case_id,
      lead_id: null,
      title,
      status: "draft",
      primary_head: "other_income",
      items: [{ description: lineDescription, quantity: 1, unit_price: subtotal, total: subtotal }],
      subtotal,
      tax_percentage: CASE_ADDENDUM_FEE_GST_PERCENT,
      tax_amount: taxAmount,
      discount_percentage: 0,
      discount_amount: 0,
      total_amount: total,
      created_by: actorId,
    })
    .select("id, invoice_number")
    .single();
  if (error || !invoice) return { ok: false, error: error?.message ?? "Could not raise the fee invoice" };

  const { error: linkErr } = await admin.from("case_addenda").update({ fee_invoice_id: invoice.id, updated_at: new Date().toISOString() }).eq("id", a.id);
  if (linkErr) return { ok: false, error: `The invoice ${invoice.invoice_number} was raised but could not be linked to the addendum: ${linkErr.message}` };

  logAudit(admin, {
    entityType: "invoice", entityId: invoice.id as string, action: "create", performedBy: actorId,
    changes: { record: { old: null, new: { case_id: a.case_id, invoice_number: invoice.invoice_number, title, total_amount: total, addendum: ref, billed_to: `${party.source}: ${party.name}` } } },
  });
  return { ok: true, invoiceId: invoice.id as string, invoiceNumber: (invoice.invoice_number as string | null) ?? null, existing: false };
}

export type ReviseFeeResult = { ok: true } | { ok: false; error: string };

/**
 * Changes the amount on a fee invoice that has not gone out yet: the line, subtotal, GST and total are recalculated together so the
 * invoice never shows an old GST. Once it is sent (a payment link exists or a statement was made) the amount is fixed, so the customer
 * is never asked to pay a figure that no longer matches.
 */
export async function reviseFeeInvoice(admin: SupabaseClient, invoiceId: string, feeAmount: number, actorId: string): Promise<ReviseFeeResult> {
  const { data: invoice } = await admin
    .from("proforma_invoices").select("id, invoice_number, status, items, subtotal, total_amount, razorpay_link_id").eq("id", invoiceId).maybeSingle();
  if (!invoice) return { ok: false, error: "The fee invoice was not found." };
  if (invoice.status !== "draft" || invoice.razorpay_link_id) return { ok: false, error: "The invoice has already been sent. Waive the fee or withdraw the addendum to start again." };
  const { data: statement } = await admin.from("billing_statements").select("id").eq("invoice_id", invoiceId).maybeSingle();
  if (statement) return { ok: false, error: "The invoice has already been sent. Waive the fee or withdraw the addendum to start again." };

  const subtotal = Math.round(feeAmount * 100) / 100;
  const taxAmount = Math.round(subtotal * CASE_ADDENDUM_FEE_GST_PERCENT) / 100;
  const total = adhocInvoiceTotal(subtotal, taxAmount);
  const items = Array.isArray(invoice.items) && invoice.items.length
    ? [{ ...(invoice.items[0] as Record<string, unknown>), unit_price: subtotal, total: subtotal }, ...invoice.items.slice(1)]
    : [];
  const { error } = await admin.from("proforma_invoices").update({ items, subtotal, tax_amount: taxAmount, total_amount: total }).eq("id", invoiceId);
  if (error) return { ok: false, error: `Could not change the invoice: ${error.message}` };
  logAudit(admin, { entityType: "invoice", entityId: invoiceId, action: "update", performedBy: actorId, changes: { subtotal: { old: invoice.subtotal, new: subtotal }, total_amount: { old: invoice.total_amount, new: total } } });
  return { ok: true };
}

export type CancelFeeResult = { ok: true; cancelled: boolean } | { ok: false; error: string };

/**
 * Cancels an unpaid fee invoice when the fee is waived or the addendum is withdrawn: closes the Razorpay link (best effort), marks the
 * invoice cancelled and voids its billing statement so it leaves receivables. A paid invoice is never cancelled here: that needs a
 * refund decision from accounts.
 */
export async function cancelFeeInvoice(admin: SupabaseClient, invoiceId: string, actorId: string, reason: string): Promise<CancelFeeResult> {
  const { data: invoice } = await admin
    .from("proforma_invoices").select("id, invoice_number, status, notes, razorpay_link_id").eq("id", invoiceId).maybeSingle();
  if (!invoice) return { ok: true, cancelled: false };
  if (invoice.status === "cancelled") return { ok: true, cancelled: false };
  if (invoice.status === "paid") return { ok: false, error: "The fee invoice is already paid. Accounts decides on a refund." };

  const { data: statement } = await admin
    .from("billing_statements").select("id, payment_status, voided_at").eq("invoice_id", invoiceId).maybeSingle();
  if (statement?.payment_status === "paid") return { ok: false, error: "The fee invoice already has a payment recorded. Accounts decides on a refund." };

  if (invoice.razorpay_link_id) {
    try {
      const { data: rows } = await admin.from("app_settings").select("key, value").in("key", ["razorpay_enabled", "razorpay_key_id", "razorpay_key_secret"]);
      const m: Record<string, string> = {};
      (rows ?? []).forEach((r: { key: string; value: string }) => { m[r.key] = r.value; });
      if (m.razorpay_enabled === "true" && m.razorpay_key_id && m.razorpay_key_secret) {
        const auth = Buffer.from(`${m.razorpay_key_id}:${m.razorpay_key_secret}`).toString("base64");
        const res = await fetch(`https://api.razorpay.com/v1/payment_links/${invoice.razorpay_link_id}/cancel`, { method: "POST", headers: { Authorization: `Basic ${auth}` } });
        if (!res.ok) console.warn("[case-fee] Razorpay link cancel failed (non-fatal):", res.status);
      }
    } catch (e) {
      console.warn("[case-fee] Razorpay cancel error (non-fatal):", e instanceof Error ? e.message : e);
    }
  }

  const notes = `${invoice.notes ? `${invoice.notes}\n` : ""}Cancelled: ${reason}`;
  const { error } = await admin.from("proforma_invoices").update({ status: "cancelled", notes }).eq("id", invoiceId);
  if (error) return { ok: false, error: `Could not cancel the fee invoice: ${error.message}` };

  if (statement && !statement.voided_at) {
    await admin.from("billing_statements").update({
      status: "voided", voided_at: new Date().toISOString(), voided_by: actorId, void_reason: reason,
    }).eq("id", statement.id);
  }
  logAudit(admin, { entityType: "invoice", entityId: invoiceId, action: "update", performedBy: actorId, changes: { status: { old: invoice.status, new: "cancelled" }, reason: { old: null, new: reason } } });
  return { ok: true, cancelled: true };
}

export interface FeeInvoice { id: string; invoice_number: string | null; status: string; total_amount: number | null; razorpay_link_url: string | null }

/** What the fee gate and the next-step bar need to know about the fee invoice, read from the database. */
export async function loadFeeFacts(
  admin: SupabaseClient,
  a: { fee_amount: number | string; fee_waived_at?: string | null; fee_override_at?: string | null; fee_invoice_id: string | null },
): Promise<FeeFacts & { invoice: FeeInvoice | null; statementId: string | null }> {
  let invoice = null as FeeInvoice | null;
  let statementId: string | null = null;
  let reported = false;
  if (a.fee_invoice_id) {
    const { data } = await admin
      .from("proforma_invoices").select("id, invoice_number, status, total_amount, razorpay_link_url").eq("id", a.fee_invoice_id).maybeSingle();
    invoice = (data as FeeInvoice | null) ?? null;
    if (invoice && invoice.status !== "paid" && invoice.status !== "cancelled") {
      const { data: st } = await admin.from("billing_statements").select("id").eq("invoice_id", invoice.id).maybeSingle();
      statementId = (st?.id as string | undefined) ?? null;
      if (statementId) {
        const { data: reports } = await admin
          .from("query_payment_reports")
          .select("id, query:queries!query_payment_reports_query_id_fkey!inner(entity_type, entity_id)")
          .eq("status", "reported")
          .eq("query.entity_type", "billing_statement")
          .eq("query.entity_id", statementId)
          .limit(1);
        reported = (reports ?? []).length > 0;
      }
    }
  }
  return {
    feeAmount: Number(a.fee_amount),
    feeWaivedAt: a.fee_waived_at ?? null,
    feeOverrideAt: a.fee_override_at ?? null,
    invoiceStatus: invoice?.status ?? null,
    reported,
    invoice,
    statementId,
  };
}
