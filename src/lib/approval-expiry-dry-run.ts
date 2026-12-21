import type { SupabaseClient } from "@supabase/supabase-js";
import { EXPIRY_SOON_DAYS, lapsesWithin, wouldLapse } from "@/lib/approval-expiry";
import { loadRequestsBy } from "@/lib/my-requests";
import { loadWaitingForMe } from "@/lib/waiting-for-me";
import type { WaitingItem } from "@/lib/waiting-for-me-types";

export interface ExpiryDryRun {
  /** The moment the report was taken (ms). */
  now: number;
  lapseToday: WaitingItem[];
  lapseSoon: WaitingItem[];
  /** Items still on the clock, pinned items left out. */
  counted: number;
  pinned: number;
  failed_kinds: string[];
}

/**
 * What expiry WOULD do today, for the admin dry-run page. Reads only.
 * Admin callers only: the waiting list as an admin sees it (plus rent on hold)
 * is joined with every requester's waiting requests, so the admin's own
 * requests — which their waiting list leaves out — are counted too.
 */
export async function loadExpiryDryRun(admin: SupabaseClient, adminUser: { id: string; role: string }, now = Date.now()): Promise<ExpiryDryRun> {
  const [waiting, everyone] = await Promise.all([loadWaitingForMe(admin, adminUser), loadRequestsBy(admin, null)]);
  const byId = new Map<string, WaitingItem>();
  for (const i of [...waiting.items, ...(waiting.on_hold ?? []), ...everyone.items]) if (!byId.has(i.id)) byId.set(i.id, i);
  const all = [...byId.values()];
  return {
    now,
    lapseToday: all.filter((i) => wouldLapse(i, now)),
    lapseSoon: all.filter((i) => lapsesWithin(i, EXPIRY_SOON_DAYS, now)),
    counted: all.filter((i) => i.expires_at).length,
    pinned: all.filter((i) => i.pinned).length,
    failed_kinds: [...new Set([...waiting.failed_kinds, ...everyone.failed_kinds])],
  };
}
