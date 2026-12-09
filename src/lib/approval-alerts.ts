import type { SupabaseClient } from "@supabase/supabase-js";
import { sendPushToUsers } from "@/lib/push";
import { loadWaitingForMe } from "@/lib/waiting-for-me";
import { isLate, type WaitingItem } from "@/lib/waiting-for-me-types";

/**
 * Outside-the-app alerts for waiting approvals (push; the morning email for
 * managers lives in the cron route). Both read the same per-person list as the
 * header button, so what you are told about is what you can decide.
 */

/** Anything older than this when first seen is backlog: logged quietly, not pushed. */
const FRESH_MS = 30 * 60 * 1000;
/** More new items than this in one run are folded into a single push. */
const MAX_INDIVIDUAL_PUSHES = 3;

export interface Approver {
  id: string;
  role: string;
  full_name: string | null;
  email: string | null;
}

export async function loadApprovers(admin: SupabaseClient): Promise<Approver[]> {
  const { data } = await admin
    .from("users")
    .select("id, role, full_name, email")
    .in("role", ["admin", "manager"])
    .eq("is_active", true);
  return (data ?? []) as Approver[];
}

/** Pushes each approver the approvals that have appeared since the last run. */
export async function runNewApprovalAlerts(admin: SupabaseClient) {
  const approvers = await loadApprovers(admin);
  let pushed = 0;
  let people = 0;

  for (const a of approvers) {
    const { items } = await loadWaitingForMe(admin, a);
    if (items.length === 0) continue;

    const { data: seenRows } = await admin
      .from("approval_alert_log")
      .select("item_id")
      .eq("user_id", a.id)
      .in("item_id", items.map((i) => i.id));
    const seen = new Set(((seenRows ?? []) as { item_id: string }[]).map((r) => r.item_id));
    const unseen = items.filter((i) => !seen.has(i.id));
    if (unseen.length === 0) continue;

    const fresh = unseen.filter((i) => Date.now() - new Date(i.created_at).getTime() < FRESH_MS);

    // Record before sending: a failed push is better missed than repeated every ten minutes.
    const { error } = await admin
      .from("approval_alert_log")
      .upsert(unseen.map((i) => ({ user_id: a.id, item_id: i.id })), { onConflict: "user_id,item_id", ignoreDuplicates: true });
    if (error) {
      console.error("[approval-alerts] could not record alerts", error.message);
      continue;
    }
    if (fresh.length === 0) continue;

    people++;
    if (fresh.length <= MAX_INDIVIDUAL_PUSHES) {
      for (const i of fresh) {
        pushed += await sendPushToUsers([a.id], {
          title: `${i.label} needs your approval`,
          body: `${i.title} — ${i.subtitle}`.slice(0, 180),
          url: "/approvals",
          tag: `approval-${i.id}`,
        });
      }
    } else {
      pushed += await sendPushToUsers([a.id], {
        title: `${fresh.length} new approvals waiting for you`,
        body: fresh.slice(0, 3).map((i) => i.title).join(" · "),
        url: "/approvals",
        tag: "approvals-new",
      });
    }
  }

  // Keep the log small: nothing older than 60 days can still be waiting and unseen.
  await admin.from("approval_alert_log").delete().lt("alerted_at", new Date(Date.now() - 60 * 86400000).toISOString());
  return { approvers: approvers.length, notified_people: people, pushes: pushed };
}

export function reminderLine(items: WaitingItem[]): { title: string; body: string } {
  const late = items.filter((i) => isLate(i)).length;
  const title = `${items.length} ${items.length === 1 ? "approval" : "approvals"} waiting for you`;
  const body = late > 0 ? `${late} waiting more than a day. Oldest: ${items[0].title}` : `Oldest: ${items[0].title}`;
  return { title, body: body.slice(0, 180) };
}
