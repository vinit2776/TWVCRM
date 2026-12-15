import { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { loadAggregatorStatementOfAccount } from "@/lib/vo-statement-of-account-server";
import { serveVoStatementOfAccount } from "@/lib/vo-statement-of-account-route";

export const maxDuration = 30;

/** GET /api/aggregators/[id]/statement-of-account?fy=<start year>: PDF of everything billed to the aggregator. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return serveVoStatementOfAccount(req, { type: "aggregator", id }, (fy) =>
    loadAggregatorStatementOfAccount(createAdminClient(), id, fy)
  );
}
