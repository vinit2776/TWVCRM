/**
 * Adds WhatsApp's delivery report to payment-reminder history rows.
 *
 * A reminder is logged "sent" the moment MSG91 accepts it. Delivered, read and
 * failed arrive later, on the webhook, which saves them on whatsapp_messages.
 * Rows are joined by message id at read time, so the two can't disagree and a
 * reminder covering several invoices shows the same status on each.
 */

import type { SupabaseClient } from "@supabase/supabase-js";

export type ReminderDeliveryStatus = "sent" | "delivered" | "read" | "failed";

interface MessageRow {
  wa_message_id: string;
  status: ReminderDeliveryStatus;
  delivered_at: string | null;
  read_at: string | null;
  error_message: string | null;
}

export interface ReminderRow {
  channel: string;
  status: string;
  error?: string | null;
  provider_message_id?: string | null;
}

/** Message ids per request: they travel in the URL. */
const CHUNK = 100;

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** "Delivered 31 Dec, 9:32 am · Read 31 Dec, 10:05 am" */
function deliveryNote(m: MessageRow): string | null {
  if (m.status === "failed") return null;
  if (m.status === "sent") return "No delivery report received";
  return [
    m.delivered_at ? `Delivered ${when(m.delivered_at)}` : null,
    m.status === "read" && m.read_at ? `Read ${when(m.read_at)}` : null,
  ].filter(Boolean).join(" · ") || null;
}

/**
 * Returns the rows with their real status and a line saying when. Pass the
 * admin client, after the caller's own role check. Never throws: without the
 * reports the history is still worth showing, as it was logged.
 */
export async function withReminderDelivery<T extends ReminderRow>(
  admin: SupabaseClient,
  rows: T[],
): Promise<(T & { delivery_note: string | null })[]> {
  const ids = [...new Set(rows.map((r) => r.provider_message_id).filter((id): id is string => !!id))];
  const byId = new Map<string, MessageRow>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await admin
      .from("whatsapp_messages")
      .select("wa_message_id, status, delivered_at, read_at, error_message")
      .in("wa_message_id", ids.slice(i, i + CHUNK));
    if (error) console.error("[reminder-delivery] lookup failed:", error.message);
    for (const m of (data ?? []) as MessageRow[]) byId.set(m.wa_message_id, m);
  }

  return rows.map((r) => {
    const m = r.provider_message_id ? byId.get(r.provider_message_id) : undefined;
    if (!m || r.status !== "sent") return { ...r, delivery_note: null };
    const failed = m.status === "failed";
    return {
      ...r,
      status: m.status,
      error: failed
        ? `Not delivered to this number${m.error_message ? `: ${m.error_message}` : ""}`
        : r.error ?? null,
      delivery_note: deliveryNote(m),
    };
  });
}

/** Statuses a report may replace. A late "delivered" must not undo "read". */
const REPLACES: Record<"delivered" | "read" | "failed", ReminderDeliveryStatus[]> = {
  delivered: ["sent", "failed"],
  read: ["sent", "failed", "delivered"],
  failed: ["sent"],
};

const MESSAGE_COLUMNS = "id, channel, template_name, to_number, entity_type, entity_id";

export interface ReportedMessage {
  id: string;
  channel: string | null;
  template_name: string | null;
  to_number: string;
  entity_type: string | null;
  entity_id: string | null;
}

/** MSG91 sends the reason as text or as an object, depending on the failure. */
function reasonText(reason: unknown): string | null {
  if (!reason) return null;
  const text = typeof reason === "string" ? reason : JSON.stringify(reason);
  return text.trim().slice(0, 300) || null;
}

/**
 * Saves one delivery report. Returns the message when its status moved, or null
 * when the report was a repeat, arrived late, or is for a message we don't have.
 */
export async function recordDeliveryReport(
  admin: SupabaseClient,
  requestId: string,
  status: "delivered" | "read" | "failed",
  reason: unknown,
  now = new Date().toISOString(),
): Promise<ReportedMessage | null> {
  const stamp = status === "delivered" ? { delivered_at: now } : status === "read" ? { read_at: now } : {};
  const move = (patch: Record<string, unknown>) =>
    admin.from("whatsapp_messages")
      .update({ status, updated_at: now, ...patch })
      .eq("wa_message_id", requestId)
      .in("status", REPLACES[status])
      .select(MESSAGE_COLUMNS)
      .maybeSingle();

  let { data, error } = await move({ ...stamp, error_message: status === "failed" ? reasonText(reason) : null });
  if (error) {
    // Code can be live before migration 00856: never lose the status over a new column.
    console.error("[reminder-delivery] report save failed, retrying without times:", error.message);
    ({ data, error } = await move({}));
    if (error) console.error("[reminder-delivery] report not saved:", error.message);
  }
  if (data) return data as ReportedMessage;

  if (status === "delivered") {
    // Read was reported first: keep it, and just add the delivery time.
    await admin.from("whatsapp_messages")
      .update({ delivered_at: now })
      .eq("wa_message_id", requestId).eq("status", "read").is("delivered_at", null);
  }
  return null;
}
