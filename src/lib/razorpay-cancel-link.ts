import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Cancel a payment link that should no longer be paid. Best effort: a link that
 * has expired or was already paid fails here, and the webhook still guards the
 * statement. Returns false when it could not be cancelled.
 */
export async function cancelStatementPaymentLink(admin: SupabaseClient, linkId: string | null): Promise<boolean> {
  if (!linkId) return true;
  try {
    const { data } = await admin
      .from("app_settings")
      .select("key, value")
      .in("key", ["razorpay_enabled", "razorpay_key_id", "razorpay_key_secret"]);
    const rzp = Object.fromEntries((data ?? []).map((r: { key: string; value: string }) => [r.key, r.value]));
    if (rzp.razorpay_enabled !== "true" || !rzp.razorpay_key_id || !rzp.razorpay_key_secret) return true;
    const auth = Buffer.from(`${rzp.razorpay_key_id}:${rzp.razorpay_key_secret}`).toString("base64");
    const res = await fetch(`https://api.razorpay.com/v1/payment_links/${linkId}/cancel`, {
      method: "POST",
      headers: { Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
