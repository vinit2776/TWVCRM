import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { pingCronHealth } from "@/lib/cron-ping";
import { runNewApprovalAlerts, runOverdueNudges } from "@/lib/approval-alerts";

export const maxDuration = 60;

/**
 * GET /api/cron/approval-alerts — every 10 minutes.
 * Pushes admins and managers any approval that has appeared since the last run, and
 * sends one in-app nudge for short-deadline approvals (voucher replacements) that have
 * gone unactioned past their deadline.
 */
export async function GET(request: NextRequest) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const admin = createAdminClient();
  const result = { ...(await runNewApprovalAlerts(admin)), ...(await runOverdueNudges(admin)) };
  await pingCronHealth("cron/approval-alerts", "ok", result);
  return NextResponse.json(result);
}
