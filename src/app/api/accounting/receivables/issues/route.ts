import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { customerOfStatements, getCallActor } from "@/lib/collection-calls-auth";
import { loadIssueContext } from "@/lib/collection-issues-server";

export const dynamic = "force-dynamic";

/** GET ?statementIds=a,b — one customer's issues, and who a new one would go to. */
export async function GET(request: NextRequest) {
  const auth = await getCallActor();
  if (auth.error) return auth.error;

  const ids = z.array(z.string().uuid()).min(1).max(50).safeParse(
    (request.nextUrl.searchParams.get("statementIds") || "").split(",").filter(Boolean),
  );
  if (!ids.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const admin = createAdminClient();
  const customer = await customerOfStatements(admin, ids.data);
  if (customer.error) return customer.error;

  try {
    return NextResponse.json(await loadIssueContext(admin, customer.ref, ids.data));
  } catch (e) {
    console.error("[receivables/issues] load failed:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Could not load the issues" }, { status: 500 });
  }
}
