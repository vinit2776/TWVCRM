import type { SupabaseClient } from "@supabase/supabase-js";
import { pinKey, type Pin } from "@/lib/approval-expiry";

/**
 * Every pin, keyed "<kind>:<item id>". Pins are few (only items someone chose
 * to keep from lapsing), so they are read whole rather than by id list.
 * Before migration 00838 the table is missing: that is simply no pins.
 */
export async function loadApprovalPins(admin: SupabaseClient): Promise<Map<string, Pin>> {
  const pins = new Map<string, Pin>();
  const { data, error } = await admin
    .from("approval_pins")
    .select("kind, item_id, note, created_at, pinner:users!approval_pins_pinned_by_fkey(full_name)")
    .limit(2000);
  if (error) {
    const code = (error as { code?: string }).code ?? "";
    if (code !== "PGRST205" && code !== "42P01") console.error("[approval-pins] load failed", error.message);
    return pins;
  }
  for (const r of (data ?? []) as Record<string, unknown>[]) {
    const pinner = Array.isArray(r.pinner) ? r.pinner[0] : r.pinner;
    pins.set(pinKey(String(r.kind), String(r.item_id)), {
      by_name: (pinner as { full_name?: string } | null)?.full_name ?? "Someone",
      at: String(r.created_at),
      note: (r.note as string | null) ?? null,
    });
  }
  return pins;
}
