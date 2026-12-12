import type { SupabaseClient } from "@supabase/supabase-js";
import { sendPushToUsers } from "@/lib/push";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { loadWaitingForMe } from "@/lib/waiting-for-me";
import { formatWaited, isLate, type WaitingItem } from "@/lib/waiting-for-me-types";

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

/**
 * Items that have a short deadline of their own (someone is blocked waiting) and have
 * passed it. Day-late approvals are left to the strip and the morning reminder, so this
 * stays a rare, meaningful nudge.
 */
export function pickOverdueToNudge(items: WaitingItem[], now = Date.now()): WaitingItem[] {
  return items.filter((i) => i.late_after_ms !== undefined && isLate(i, now));
}

/**
 * Once per approver per request, an in-app notification when a short-deadline approval
 * (voucher replacement) has sat unactioned past its deadline. Runs on the same every-10-
 * minutes job as the new-approval push, so it lands within ~10 minutes of the deadline.
 * Stops on its own: a request someone has decided is no longer in anyone's list.
 */
export async function runOverdueNudges(admin: SupabaseClient) {
  const approvers = await loadApprovers(admin);
  let nudged = 0;

  for (const a of approvers) {
    const { items } = await loadWaitingForMe(admin, a);
    const overdue = pickOverdueToNudge(items);
    if (overdue.length === 0) continue;

    const keys = overdue.map((i) => `overdue-${i.id}`);
    const { data: seenRows } = await admin.from("approval_alert_log").select("item_id").eq("user_id", a.id).in("item_id", keys);
    const seen = new Set(((seenRows ?? []) as { item_id: string }[]).map((r) => r.item_id));
    const unseen = overdue.filter((i) => !seen.has(`overdue-${i.id}`));
    if (unseen.length === 0) continue;

    // Record before sending: a missed nudge beats the same nudge every ten minutes.
    const { error } = await admin
      .from("approval_alert_log")
      .upsert(unseen.map((i) => ({ user_id: a.id, item_id: `overdue-${i.id}` })), { onConflict: "user_id,item_id", ignoreDuplicates: true });
    if (error) {
      console.error("[approval-alerts] could not record overdue nudges", error.message);
      continue;
    }

    const oldest = unseen[0];
    const waited = formatWaited(Date.now() - new Date(oldest.created_at).getTime());
    await createNotificationsForUsers([a.id], {
      type: "approval_overdue",
      title: unseen.length === 1 ? `${oldest.label} is waiting for approval` : `${unseen.length} approvals are waiting too long`,
      body: unseen.length === 1
        ? `${oldest.title} (${oldest.subtitle}) has waited ${waited}. Someone is blocked until it is approved or rejected.`
        : `Oldest: ${oldest.title} (waited ${waited}). People are blocked until these are decided.`,
      url: "/approvals",
    });
    nudged += unseen.length;
  }
  return { overdue_nudged: nudged };
}

export function reminderLine(items: WaitingItem[]): { title: string; body: string } {
  const late = items.filter((i) => isLate(i)).length;
  const title = `${items.length} ${items.length === 1 ? "approval" : "approvals"} waiting for you`;
  const body = late > 0 ? `${late} overdue. Oldest: ${items[0].title}` : `Oldest: ${items[0].title}`;
  return { title, body: body.slice(0, 180) };
}
