import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { parseVoReminderMode } from "@/lib/vo-reminder-plan";
import { buildActivationView } from "@/lib/case-activation";
import { loadActivationInput } from "@/lib/case-auto-activation";

/** GET: what is still pending before a case goes live, and its payment follow-ups. */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let input;
  try {
    input = await loadActivationInput(supabase, id);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not load the case" }, { status: 500 });
  }
  if (!input) return NextResponse.json({ error: "Case not found" }, { status: 404 });

  // Service client: the switch is in app settings, which not every role can read.
  const { data: settings } = await createAdminClient()
    .from("app_settings")
    .select("key, value")
    .in("key", ["vo_reminders_mode", "vo_reminders_go_live_at"]);
  const setting = (key: string) => settings?.find((s) => s.key === key)?.value ?? null;

  return NextResponse.json({
    data: buildActivationView({
      ...input,
      voReminders: {
        mode: parseVoReminderMode(setting("vo_reminders_mode")),
        goLiveAt: setting("vo_reminders_go_live_at") || null,
      },
    }),
  });
}
