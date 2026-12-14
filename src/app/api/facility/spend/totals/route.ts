import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { isSpendSchemaMissing } from "@/lib/task-spend";
import { loadTaskSpendSummary } from "@/lib/task-spend-summary";

// Money on tasks by centre and month, and everything that is stuck right now with who can move it.
// Read-only. The month follows the request's date (the day paid for a past payment), the same date
// the budgets use.
const ROLES = ["admin", "manager", "accounts", "office_admin"];
const IST_MS = 330 * 60 * 1000;

export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !ROLES.includes(dbUser.role)) return NextResponse.json({ error: "Access denied" }, { status: 403 });

  const nowIst = new Date(Date.now() + IST_MS).toISOString().slice(0, 7);
  const asked = request.nextUrl.searchParams.get("month");
  const month = asked && /^\d{4}-\d{2}$/.test(asked) ? asked : nowIst;

  const { summary, error } = await loadTaskSpendSummary(createAdminClient(), month);
  if (isSpendSchemaMissing(error)) return NextResponse.json({ data: null, not_set_up: true });
  if (error || !summary) return NextResponse.json({ error: error?.message ?? "Could not load task spend" }, { status: 500 });
  return NextResponse.json({ data: summary });
}
