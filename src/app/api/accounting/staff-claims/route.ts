import { NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { isSpendSchemaMissing } from "@/lib/task-spend";

// Money a staff member paid from their own pocket for a task and is waiting to get back.
// Read-only: repaying or sending back happens through the ticket's spend route.
const ROLES = ["admin", "accounts"];

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !ROLES.includes(dbUser.role)) return NextResponse.json({ error: "Access denied" }, { status: 403 });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("purchase_requests")
    .select("*")
    .eq("spend_paid_by", "staff")
    .is("spend_repaid_on", null)
    .eq("status", "approved")
    .not("facility_issue_id", "is", null)
    .order("spend_recorded_at", { ascending: true });
  if (isSpendSchemaMissing(error)) return NextResponse.json({ data: [] });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const rows = data ?? [];
  const issueIds = [...new Set(rows.map((r) => r.facility_issue_id as string))];
  const staffIds = [...new Set(rows.map((r) => r.spend_paid_staff_id as string | null).filter((v): v is string => !!v))];
  const [issues, staff] = await Promise.all([
    issueIds.length ? admin.from("facility_issues").select("id, issue_number, title").in("id", issueIds) : Promise.resolve({ data: [] }),
    staffIds.length ? admin.from("users").select("id, full_name").in("id", staffIds) : Promise.resolve({ data: [] }),
  ]);

  return NextResponse.json({
    data: rows.map((r) => {
      const issue = (issues.data ?? []).find((i) => i.id === r.facility_issue_id);
      return {
        id: r.id,
        pr_number: r.pr_number,
        issue_id: r.facility_issue_id,
        issue_number: issue?.issue_number ?? null,
        issue_title: issue?.title ?? null,
        purpose: r.notes,
        amount: Number(r.spend_claim_amount ?? r.total_estimated_amount),
        approved_amount: Number(r.total_estimated_amount),
        is_claim: r.spend_claim_amount != null,
        paid_on: r.spend_paid_on,
        paid_mode: r.spend_paid_mode,
        paid_reference: r.spend_paid_reference,
        staff_id: r.spend_paid_staff_id,
        staff_name: (staff.data ?? []).find((s) => s.id === r.spend_paid_staff_id)?.full_name ?? null,
        has_bill: !!r.spend_bill_path,
        bill_name: r.spend_bill_name ?? null,
        entered_at: r.spend_recorded_at ?? r.created_at,
        viewer_id: dbUser.id,
      };
    }),
  });
}
