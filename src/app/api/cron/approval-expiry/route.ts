import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { withCronHealth } from "@/lib/cron-ping";
import { isApprovalExpiryEnabled } from "@/lib/approval-expiry-server";
import { runApprovalExpiry } from "@/lib/approval-expiry-run";
import { summarizeRun } from "@/lib/approval-expiry-run-plan";

export const maxDuration = 300;

/**
 * GET /api/cron/approval-expiry — daily 20:30 UTC (02:00 IST).
 *
 * Closes every approval that has waited 14 days without a decision and is not
 * pinned, as a reject with the expiry reason (rent: cancelled). Does nothing
 * unless an admin has switched it on (app_settings.approval_expiry_enabled).
 */
async function handler(request: NextRequest) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const admin = createAdminClient();
  if (!(await isApprovalExpiryEnabled(admin, { fresh: true }))) {
    return NextResponse.json({ enabled: false });
  }

  const result = await runApprovalExpiry(admin, { dryRun: false });
  console.log(`[cron/approval-expiry] ${summarizeRun(result)}`);
  return NextResponse.json({ enabled: true, summary: summarizeRun(result), ...result });
}

export const GET = withCronHealth("cron/approval-expiry", handler);
