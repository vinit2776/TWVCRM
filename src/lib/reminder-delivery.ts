/**
 * Carries a late WhatsApp delivery report back to the payment-reminder history.
 *
 * A reminder is logged "sent" as soon as MSG91 accepts it. Meta can still fail
 * to deliver it afterwards, and without this the history staff read before
 * calling a customer keeps claiming the customer was reached.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { normalisePhone } from "@/lib/whatsapp";

export const WHATSAPP_UNDELIVERED_NOTE =
  "Not delivered: WhatsApp could not deliver this message to the customer's number";

/** History rows are written right after the send, so they sit within this. */
const MATCH_WINDOW_MS = 60_000;

const HISTORY_TABLES = [
  { table: "billing_reminder_sends", timeColumn: "sent_at" },
  { table: "receivable_reminder_sends", timeColumn: "created_at" },
] as const;

export interface DeliveryReportMessage {
  channel: string | null;
  template_name: string | null;
  to_number: string | null;
  created_at: string;
}

/**
 * The history rows carry no message id, so one send is identified by recipient
 * and time: written after this message was logged and before the next reminder
 * to the same number. A combined reminder writes one row per invoice, and all
 * of them fall in that slot.
 */
export async function syncReminderDelivery(
  admin: SupabaseClient,
  message: DeliveryReportMessage,
  status: "delivered" | "read" | "failed",
): Promise<void> {
  const { channel, template_name, to_number, created_at } = message;
  if (channel !== "whatsapp" || template_name !== "payment_reminder" || !to_number) return;

  const { data: next, error: nextError } = await admin
    .from("whatsapp_messages")
    .select("created_at")
    .eq("template_name", "payment_reminder")
    .eq("to_number", to_number)
    .eq("direction", "outbound")
    .gt("created_at", created_at)
    .order("created_at", { ascending: true })
    .limit(1);
  if (nextError) throw new Error(nextError.message);

  const windowEnd = new Date(Date.parse(created_at) + MATCH_WINDOW_MS).toISOString();
  const nextAt = next?.[0]?.created_at as string | undefined;
  const until = nextAt && Date.parse(nextAt) < Date.parse(windowEnd) ? nextAt : windowEnd;

  const failed = status === "failed";

  for (const { table, timeColumn } of HISTORY_TABLES) {
    let query = admin
      .from(table)
      .select("id, recipient")
      .eq("channel", "whatsapp")
      .eq("status", failed ? "sent" : "failed")
      .gte(timeColumn, created_at)
      .lt(timeColumn, until);
    // A later "delivered" (MSG91 retries) only undoes what this module marked.
    if (!failed) query = query.eq("error", WHATSAPP_UNDELIVERED_NOTE);

    const { data: rows, error } = await query;
    if (error) throw new Error(error.message);

    const ids = (rows ?? [])
      .filter((r) => normalisePhone(String(r.recipient ?? "")) === to_number)
      .map((r) => r.id as string);
    if (ids.length === 0) continue;

    const { error: updateError } = await admin
      .from(table)
      .update(failed
        ? { status: "failed", error: WHATSAPP_UNDELIVERED_NOTE }
        : { status: "sent", error: null })
      .in("id", ids);
    if (updateError) throw new Error(updateError.message);
  }
}
