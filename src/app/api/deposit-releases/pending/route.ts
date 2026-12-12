import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/exit-settlement-server";
import { loadPendingReleases } from "@/lib/deposit-release-queue";

const VIEW_ROLES = ["admin", "manager", "sales_rep", "accounts"] as const;

/** GET /api/deposit-releases/pending — finished contracts whose deposit is still held. */
export async function GET() {
  const auth = await requireRole(VIEW_ROLES, "You can't see pending deposit releases.");
  if ("error" in auth) return auth.error;
  try {
    return NextResponse.json({ data: await loadPendingReleases(createAdminClient()) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not load" }, { status: 500 });
  }
}
