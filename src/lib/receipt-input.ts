import type { SupabaseClient } from "@supabase/supabase-js";
import { isFutureDate } from "@/lib/payment-dates";

/** The fields every manual receipt on a proposal carries (multipart form). */
export interface ReceiptInput {
  amount: number;
  reference: string | null;
  medium: string | null;
  notes: string;
  /** When the money reached the bank. */
  receivedAt: string;
  /** YYYY-MM-DD, as billing_payments wants it. */
  receivedDate: string;
  proof: File | null;
}

const IST_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });

export function parseReceiptForm(form: FormData, now: Date = new Date()): ReceiptInput | { error: string } {
  const text = (key: string) => (form.get(key) as string | null)?.trim() || null;
  const amount = Math.round(parseFloat(text("amount") || "") * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) return { error: "Valid payment amount is required" };
  const notes = text("notes");
  if (!notes || notes.length < 10) {
    return { error: "Add an internal note (at least 10 characters) so accounts can book this correctly" };
  }

  const today = IST_DAY.format(now);
  const date = text("payment_date") || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) {
    return { error: "Enter a valid date received" };
  }
  if (isFutureDate(date)) return { error: "Date received in bank can't be in the future" };

  return {
    amount,
    reference: text("reference"),
    medium: text("payment_medium"),
    notes,
    // A past date has no time of day; noon IST keeps it on that day everywhere.
    receivedAt: date === today ? now.toISOString() : new Date(`${date}T12:00:00+05:30`).toISOString(),
    receivedDate: date,
    proof: (form.get("payment_proof") as File | null) || null,
  };
}

/** Uploads the proof to crm-documents. Non-fatal: the receipt is worth keeping without it. */
export async function uploadReceiptProof(
  client: SupabaseClient,
  proof: File | null,
  pathWithoutExt: string,
): Promise<{ path: string; url: string | null } | null> {
  if (!proof || proof.size === 0) return null;
  const ext = proof.name.split(".").pop()?.toLowerCase() || "jpg";
  const path = `${pathWithoutExt}-${Date.now()}.${ext}`;
  const { error } = await client.storage
    .from("crm-documents")
    .upload(path, Buffer.from(await proof.arrayBuffer()), { contentType: proof.type || "application/octet-stream", upsert: false });
  if (error) {
    console.error("[receipt] proof upload error:", error.message);
    return null;
  }
  const url = client.storage.from("crm-documents").getPublicUrl(path).data?.publicUrl || null;
  return { path, url };
}
