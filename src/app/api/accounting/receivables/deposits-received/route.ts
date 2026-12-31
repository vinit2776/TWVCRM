import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { loadDepositsReceived, matchDepositsReceived } from "@/lib/deposits-received";

export const dynamic = "force-dynamic";

/** GET /api/accounting/receivables/deposits-received?search= — same roles as the Paid tab. */
export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase
    .from("users").select("role").eq("auth_id", user.id).single();
  if (!dbUser || !["admin", "manager", "accounts", "sales_rep"].includes(dbUser.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const rows = await loadDepositsReceived(createAdminClient());
    return NextResponse.json({ rows: matchDepositsReceived(rows, req.nextUrl.searchParams.get("search") || "") });
  } catch (err) {
    console.error("[deposits-received]", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Could not load the deposits" }, { status: 500 });
  }
}
