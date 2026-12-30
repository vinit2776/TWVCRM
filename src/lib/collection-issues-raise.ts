/**
 * Raising what a payment call asked for. Both go through the same handlers the
 * task and query screens use, so routing, turnaround times, notifications and
 * audit are identical. They read the signed-in user from the request cookies.
 */

import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { POST as createIssue } from "@/app/api/facility/issues/route";
import { POST as createQuery } from "@/app/api/queries/route";
import { ISSUE_KINDS, disputeAudience, taskDescription, taskTitle, type IssueKind } from "@/lib/collection-issues";
import type { TaskTarget } from "@/lib/collection-issues-server";
import type { FacilityIssuePriority } from "@/types";

const jsonRequest = (path: string, body: unknown) =>
  new NextRequest(new URL(path, "http://internal"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export async function raiseTask(
  admin: SupabaseClient,
  o: {
    target: TaskTarget;
    kind: IssueKind;
    locationId: string;
    priority: FacilityIssuePriority;
    /** For a sales task. */
    assigneeId: string | null;
    dueDate?: string;
    notes: string;
    contactName: string;
    contactPhone?: string;
    loggedBy: string;
  },
): Promise<{ id: string; number: string } | null> {
  const sales = o.kind === "sales";
  const res = await createIssue(jsonRequest("/api/facility/issues", {
    task_type: sales ? "delegated_task" : "reported_problem",
    scope: ISSUE_KINDS[o.kind].scope,
    location_id: o.locationId,
    title: taskTitle(o.target.customer, o.notes),
    description: taskDescription({ ...o, invoices: o.target.invoices }),
    priority: o.priority,
    reported_via: "phone",
    ...(sales
      ? { assigned_to: o.assigneeId, due_date: `${o.dueDate}T18:00:00+05:30` }
      // The sales owner follows a facility task, and is told when it is raised.
      : { additional_assignee_ids: o.target.owner ? [o.target.owner.id] : [] }),
  }));
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.data) {
    console.error("[collection-calls] task not raised:", json?.error ?? res.status);
    return null;
  }
  // Set here rather than passed in: the task screens only allow a live contract
  // on a reported problem, and a sales task or an ended contract needs it too.
  if (o.target.contractId) {
    const { error } = await admin.from("facility_issues").update({ contract_id: o.target.contractId }).eq("id", json.data.id);
    if (error) console.error("[collection-calls] task not linked to contract:", error.message);
  }
  return { id: json.data.id, number: json.data.issue_number };
}

/** One query per invoice. Returns the ids raised. */
export async function raiseDisputeQueries(
  admin: SupabaseClient,
  o: { statementIds: string[]; ownerId: string | null; notes: string },
): Promise<string[]> {
  const { data: accounts, error } = await admin.from("users").select("id").eq("is_active", true).eq("role", "accounts");
  if (error) console.error("[collection-calls] accounts users not loaded:", error.message);
  const audience = disputeAudience(o.ownerId, (accounts ?? []).map((u) => u.id as string));

  const ids: string[] = [];
  for (const statementId of o.statementIds) {
    const res = await createQuery(jsonRequest("/api/queries", {
      entity_type: "billing_statement",
      entity_id: statementId,
      body: `Customer disputes this bill: ${o.notes.trim()}`,
      kind: "action_needed",
      ...audience,
    }));
    const json = await res.json().catch(() => null);
    if (res.ok && json?.id) ids.push(json.id);
    else console.error("[collection-calls] query not raised:", json?.error ?? res.status);
  }
  return ids;
}
