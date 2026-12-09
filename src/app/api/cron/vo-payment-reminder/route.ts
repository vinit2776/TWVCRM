import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { withCronHealth } from "@/lib/cron-ping";
import { runVoReminders } from "@/lib/vo-reminder-send";

export const maxDuration = 300;
const STOP_STARTING_AFTER_MS = 240_000;

/**
 * Daily combined payment reminder for Virtual Office invoices (one email per
 * billed party). Mode comes from app_settings.vo_reminders_mode: off (default,
 * and anything unrecognised) does nothing, dry_run only emails an internal
 * digest, live sends. ?dry=1 can only make a run more cautious.
 * See src/lib/vo-reminder-send.ts for the safety rules.
 */
async function handler(request: NextRequest) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const admin = await createAdminClient();
  const started = Date.now();
  const report = await runVoReminders(admin, {
    forceDry: new URL(request.url).searchParams.get("dry") === "1",
    deadlineMs: started + STOP_STARTING_AFTER_MS,
  });
  return NextResponse.json({ success: true, ...report });
}

export const GET = withCronHealth("cron/vo-payment-reminder", handler);
