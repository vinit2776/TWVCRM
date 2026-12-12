import type { SupabaseClient } from "@supabase/supabase-js";

/** Best-effort: a link that is already expired/paid fails here and that is
 *  fine — the payments webhook also refuses voided statements. */
export async function cancelPaymentLink(admin: SupabaseClient, linkId: string | null): Promise<void> {
  if (!linkId) return;
  try {
    const { data: rzpSettings } = await admin
      .from("app_settings").select("key, value")
      .in("key", ["razorpay_enabled", "razorpay_key_id", "razorpay_key_secret"]);
    const rzp: Record<string, string> = {};
    (rzpSettings || []).forEach((r: { key: string; value: string }) => { rzp[r.key] = r.value; });
    if (rzp.razorpay_enabled === "true" && rzp.razorpay_key_id && rzp.razorpay_key_secret) {
      const auth = Buffer.from(`${rzp.razorpay_key_id}:${rzp.razorpay_key_secret}`).toString("base64");
      const res = await fetch(
        `https://api.razorpay.com/v1/payment_links/${linkId}/cancel`,
        { method: "POST", headers: { Authorization: `Basic ${auth}` } },
      );
      if (!res.ok) console.warn("[statement cancel] Razorpay link cancel failed (non-fatal)");
    }
  } catch {
    console.warn("[statement cancel] Razorpay cancel error (non-fatal)");
  }
}

export interface PiCancelStatement {
  id: string;
  status: string;
  notes: string | null;
  invoice_id: string | null;
  razorpay_payment_link_id: string | null;
}

export interface PiCancelResult {
  ok: boolean;
  error?: string;
  released: Record<string, number>;
}

/**
 * Voids a CRM proforma and frees its usage so it can be billed again. Shared
 * by the approval route; the request route never calls it directly.
 */
export async function executePiCancel(
  admin: SupabaseClient,
  s: PiCancelStatement,
  reason: string,
  byUserId: string,
): Promise<PiCancelResult> {
  const now = new Date().toISOString();
  const { data: updated, error } = await admin
    .from("billing_statements")
    .update({
      status: "voided",
      lifecycle_stage: "cancelled",
      voided_at: now,
      voided_by: byUserId,
      void_reason: reason,
      notes: [s.notes, `--- CANCELLED ${new Date().toLocaleDateString("en-IN")} ---`, `Reason: ${reason}`]
        .filter(Boolean).join("\n"),
    })
    .eq("id", s.id)
    .is("voided_at", null)
    .select("id");
  if (error) return { ok: false, error: error.message, released: {} };
  if (!updated || updated.length === 0) {
    return { ok: false, error: "This invoice is already cancelled.", released: {} };
  }

  await cancelPaymentLink(admin, s.razorpay_payment_link_id);

  // Release usage so it can be billed again (same four tables void releases;
  // missing one silently loses revenue).
  const released: Record<string, number> = {};
  const release = async (table: string, patch: Record<string, unknown>) => {
    const { data } = await admin.from(table).update(patch).eq("billing_statement_id", s.id).select("id");
    released[table] = data?.length ?? 0;
  };
  await release("usage_charges", { billing_statement_id: null, status: "pending" });
  await release("bookings", { billing_statement_id: null });
  await release("service_usage_records", { billing_statement_id: null, is_billed: false });
  await release("facility_usage_records", { billing_statement_id: null });

  // An ad-hoc invoice carries its own status; keep it in step.
  if (s.invoice_id) {
    await admin.from("proforma_invoices").update({ status: "cancelled" }).eq("id", s.invoice_id).neq("status", "paid");
  }
  return { ok: true, released };
}
