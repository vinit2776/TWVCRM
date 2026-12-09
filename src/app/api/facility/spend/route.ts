import { NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { getApprovalThreshold } from "@/lib/procurement/approval-threshold";
import { isSpendSchemaMissing } from "@/lib/task-spend";
import { loadSpendPeople, loadSpendRows, summariseByIssue } from "@/lib/task-spend-server";

/** Spend status per ticket, for the task list and the approval surfaces. No phone numbers. */
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  const admin = createAdminClient();
  const { rows, error } = await loadSpendRows(admin);
  if (isSpendSchemaMissing(error)) return NextResponse.json({ data: null });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!rows.length) return NextResponse.json({ data: {} });

  const [people, threshold, issues] = await Promise.all([
    loadSpendPeople(admin, rows.map((r) => r.requested_by)),
    getApprovalThreshold(supabase),
    supabase.from("facility_issues").select("id, issue_number").in("id", rows.map((r) => r.facility_issue_id)),
  ]);
  const summary = summariseByIssue(rows, { people, threshold, viewerId: dbUser.id });

  return NextResponse.json({
    data: Object.fromEntries(
      Object.entries(summary).map(([issueId, s]) => {
        const { contacts, ...rest } = s;
        void contacts;
        return [issueId, { ...rest, issue_number: issues.data?.find((i) => i.id === issueId)?.issue_number ?? "" }];
      })
    ),
  });
}
