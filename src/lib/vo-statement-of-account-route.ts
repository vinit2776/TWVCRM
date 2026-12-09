import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { buildStatementOfAccountPdf, type SoaResult } from "@/lib/statement-of-account-server";
import { currentFyStartYear, SOA_FY_COUNT } from "@/lib/statement-of-account";
import { VoStatementError } from "@/lib/vo-statement-of-account-server";

const ALLOWED_ROLES = ["admin", "manager", "accounts", "sales_rep"];

/**
 * Shared by the aggregator and case statement routes: sign-in and role check,
 * the financial-year parameter, the PDF response and the audit entry.
 * Read-only: nothing is sent to anyone.
 */
export async function serveVoStatementOfAccount(
  req: NextRequest,
  entity: { type: "aggregator" | "case"; id: string },
  load: (fyStartYear: number) => Promise<SoaResult>
): Promise<NextResponse> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !ALLOWED_ROLES.includes(dbUser.role)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  const cur = currentFyStartYear();
  const fy = Number(req.nextUrl.searchParams.get("fy") ?? cur);
  if (!Number.isInteger(fy) || fy > cur || fy <= cur - SOA_FY_COUNT) {
    return NextResponse.json({ error: "Invalid financial year" }, { status: 400 });
  }

  try {
    const result = await load(fy);
    // The same figures for the on-screen statement.
    if (req.nextUrl.searchParams.get("format") === "json") {
      return NextResponse.json({ ledger: result.ledger, party: result.party });
    }
    const pdf = buildStatementOfAccountPdf(result);
    void logAudit(createAdminClient(), {
      entityType: entity.type,
      entityId: entity.id,
      action: "view",
      performedBy: dbUser.id,
      changes: { statement_of_account: { old: null, new: fy } },
    });
    const filename = `Statement-of-Account-${result.ledger.range.label.replace(/[^A-Za-z0-9]+/g, "-")}.pdf`;
    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(pdf.length),
      },
    });
  } catch (e) {
    if (e instanceof VoStatementError) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed to build statement" }, { status: 500 });
  }
}
