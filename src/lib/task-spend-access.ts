import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { canWorkOnIssue } from "@/lib/facility";

/** Who is asking, about which ticket, and whether they may ask for money on it. */
export async function spendContext(issueId: string) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };

  const { data: dbUser } = await supabase
    .from("users").select("id, full_name, role").eq("auth_id", user.id).single();
  if (!dbUser) return { error: NextResponse.json({ error: "User not found" }, { status: 403 }) };

  const { data: issue } = await supabase
    .from("facility_issues")
    .select("id, issue_number, title, status, location_id, assigned_to, reported_by, location:locations(company_id)")
    .eq("id", issueId)
    .maybeSingle();
  if (!issue) return { error: NextResponse.json({ error: "Ticket not found" }, { status: 404 }) };

  // Whoever is doing or raised the work can ask for money for it, whatever their role.
  const { data: collaborator } = await supabase
    .from("facility_issue_collaborators")
    .select("user_id").eq("issue_id", issueId).eq("user_id", dbUser.id).maybeSingle();
  const canRaise =
    issue.reported_by === dbUser.id ||
    !!collaborator ||
    (await canWorkOnIssue(supabase, issueId, dbUser));

  return { supabase, dbUser, issue, canRaise };
}

export const notSetUp = () =>
  NextResponse.json({ error: "Task spend is not set up yet", not_set_up: true }, { status: 503 });
