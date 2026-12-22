import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { evictCachedSetting } from "@/lib/app-settings-cache";
import { requireRole } from "@/lib/vo-reminders-route";
import { VO_REMINDERS_GO_LIVE_SETTING, VO_REMINDERS_MODE_SETTING, parseGoLive } from "@/lib/vo-reminder-send";

const Body = z.object({ mode: z.enum(["off", "dry_run", "live"]), goLiveAt: z.string().optional() });

/**
 * POST /api/vo-reminders/settings — admin sets the reminder mode. Turning it
 * to live sets the go-live date to now only when none is set, so invoices that
 * already exist become backlog and wait for sign-off.
 */
export async function POST(req: Request) {
  const auth = await requireRole(["admin"]);
  if (auth instanceof NextResponse) return auth;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "mode must be off, dry_run or live" }, { status: 400 });
  if (parsed.data.goLiveAt && !parseGoLive(parsed.data.goLiveAt)) return NextResponse.json({ error: "goLiveAt is not a valid date" }, { status: 400 });

  const admin = createAdminClient();
  const { data: cur } = await admin.from("app_settings").select("key, value").in("key", [VO_REMINDERS_MODE_SETTING, VO_REMINDERS_GO_LIVE_SETTING]);
  const get = (k: string) => ((cur ?? []) as { key: string; value: string | null }[]).find((r) => r.key === k)?.value ?? null;
  const goLive = parseGoLive(parsed.data.goLiveAt) ?? parseGoLive(get(VO_REMINDERS_GO_LIVE_SETTING)) ?? (parsed.data.mode === "live" ? new Date().toISOString() : null);

  const writes: { key: string; value: string; updated_by: string }[] = [{ key: VO_REMINDERS_MODE_SETTING, value: parsed.data.mode, updated_by: auth.id }];
  if (goLive) writes.push({ key: VO_REMINDERS_GO_LIVE_SETTING, value: goLive, updated_by: auth.id });
  const { error } = await admin.from("app_settings").upsert(writes, { onConflict: "key" });
  if (error) return NextResponse.json({ error: "Could not save the setting" }, { status: 500 });
  for (const w of writes) evictCachedSetting(w.key);
  void logAudit(admin, {
    entityType: "app_setting", entityId: VO_REMINDERS_MODE_SETTING, action: "update", performedBy: auth.id,
    changes: { mode: { old: get(VO_REMINDERS_MODE_SETTING), new: parsed.data.mode }, go_live_at: { old: get(VO_REMINDERS_GO_LIVE_SETTING), new: goLive } },
  });
  return NextResponse.json({ mode: parsed.data.mode, goLiveAt: goLive });
}
