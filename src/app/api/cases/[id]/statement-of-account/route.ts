import { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { loadCaseStatementOfAccount } from "@/lib/vo-statement-of-account-server";
import { serveVoStatementOfAccount } from "@/lib/vo-statement-of-account-route";

export const maxDuration = 30;

/**
 * GET /api/cases/[id]/statement-of-account?fy=<start year>: PDF for whoever the
 * case is billed to (its aggregator, or the direct customer with their other cases).
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return serveVoStatementOfAccount(req, { type: "case", id }, (fy) =>
    loadCaseStatementOfAccount(createAdminClient(), id, fy)
  );
}
