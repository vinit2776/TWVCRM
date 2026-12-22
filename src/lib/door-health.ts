import type { SupabaseClient } from "@supabase/supabase-js";

/** Failed 5-minute polls in a row before a door counts as offline and IT is emailed (about 15 minutes). */
export const OFFLINE_AFTER_FAILURES = 3;
/** A door not heard from for this long shows as offline even if the cron itself stopped. */
export const STALE_AFTER_MS = 20 * 60 * 1000;

export type DoorHealthFields = {
  consecutive_failures?: number | null;
  offline_since?: string | null;
  offline_alert_sent_at?: string | null;
  last_ping_at?: string | null;
  last_ping_success?: boolean | null;
  last_polled_at?: string | null;
  last_error?: string | null;
};

export type DoorState = "online" | "offline" | "unknown";

/** What the UI shows for a door. Unknown means we have never reached or missed it yet. */
export function doorState(d: DoorHealthFields, now: Date = new Date()): DoorState {
  if (d.offline_since) return "offline";
  if ((d.consecutive_failures ?? 0) >= OFFLINE_AFTER_FAILURES) return "offline";
  if (d.last_ping_success === false && !d.last_ping_at) return "unknown";
  if (d.last_ping_at) {
    const age = now.getTime() - new Date(d.last_ping_at).getTime();
    if (d.last_ping_success === true) return age > STALE_AFTER_MS ? "offline" : "online";
    // A single failed poll is a blip, not an outage yet.
    return "online";
  }
  return "unknown";
}

export type HealthTransition = {
  patch: Record<string, unknown>;
  /** Send the "door is offline" email now. */
  alertDown: boolean;
  /** Send the "door is back" email now. */
  alertUp: boolean;
};

/** Pure: given the stored state and this poll's outcome, the row patch and which emails to send. */
export function nextHealth(prev: DoorHealthFields, ok: boolean, error: string | null, now: Date): HealthTransition {
  const iso = now.toISOString();
  if (ok) {
    return {
      patch: {
        last_ping_at: iso,
        last_ping_success: true,
        consecutive_failures: 0,
        offline_since: null,
        last_error: null,
        offline_alert_sent_at: null,
      },
      alertDown: false,
      alertUp: !!prev.offline_alert_sent_at,
    };
  }
  const failures = (prev.consecutive_failures ?? 0) + 1;
  const isOffline = failures >= OFFLINE_AFTER_FAILURES;
  const alertDown = isOffline && !prev.offline_alert_sent_at;
  return {
    patch: {
      last_ping_at: iso,
      last_ping_success: false,
      consecutive_failures: failures,
      last_error: error ? error.slice(0, 300) : null,
      // Set when the door is declared offline (third miss), kept until it recovers.
      offline_since: isOffline ? prev.offline_since ?? iso : prev.offline_since ?? null,
      ...(alertDown ? { offline_alert_sent_at: iso } : {}),
    },
    alertDown,
    alertUp: false,
  };
}

const NEW_COLUMNS = ["consecutive_failures", "offline_since", "last_error", "offline_alert_sent_at"] as const;

/**
 * Record one reach / miss for a door. Never throws: health tracking must not
 * break event polling, and it must keep working before migration 00812 is applied
 * (then only the older last_ping_* columns are written).
 */
export async function recordDoorHealth(
  admin: SupabaseClient,
  deviceId: string,
  ok: boolean,
  error: string | null,
  now: Date = new Date()
): Promise<{ alertDown: boolean; alertUp: boolean }> {
  try {
    let prev: DoorHealthFields = {};
    const { data, error: readErr } = await admin
      .from("cosec_devices")
      .select("consecutive_failures, offline_since, offline_alert_sent_at")
      .eq("id", deviceId)
      .maybeSingle();
    const hasNewColumns = !readErr;
    if (data) prev = data as DoorHealthFields;

    const t = nextHealth(prev, ok, error, now);
    const patch = { ...t.patch };
    if (!hasNewColumns) for (const c of NEW_COLUMNS) delete patch[c];

    const { error: upErr } = await admin.from("cosec_devices").update(patch).eq("id", deviceId);
    if (upErr) {
      console.error("[door-health] update failed:", upErr.message);
      return { alertDown: false, alertUp: false };
    }
    // Without the new columns we cannot remember an alert was sent, so never email.
    return hasNewColumns ? { alertDown: t.alertDown, alertUp: t.alertUp } : { alertDown: false, alertUp: false };
  } catch (err) {
    console.error("[door-health] error:", err instanceof Error ? err.message : err);
    return { alertDown: false, alertUp: false };
  }
}
