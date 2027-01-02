import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import {
  generateIssueNumber,
  computeSlaTarget,
  computeClaimSlaTarget,
  canDelegateTo,
  logIssueEvent,
} from "@/lib/facility";
import { notifyIssueAssignee, notifyAdminsStaleAssignee } from "@/lib/facility-notifications";
import { createAdminClient } from "@/lib/supabase/server";
import { classify } from "@/lib/facility-classifier";
import { checkTicketContract } from "@/lib/facility/ticket-customer";
import type { FacilityScope, FacilityIssuePriority, FacilityReportedVia, FacilityTaskType } from "@/types";

const VALID_PRIORITY: FacilityIssuePriority[] = ["low", "medium", "high", "critical"];
const VALID_VIA: FacilityReportedVia[] = ["walk_in", "phone", "whatsapp", "email", "self_service", "proactive", "feedback"];
const VALID_TASK_TYPE: FacilityTaskType[] = ["reported_problem", "delegated_task"];
const VALID_SCOPE: FacilityScope[] = ["it", "hvac", "plumbing", "electrical", "housekeeping", "security", "other", "facility"];

export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const scope = searchParams.get("scope");
  const status = searchParams.getAll("status");
  const priority = searchParams.get("priority");
  const locationId = searchParams.get("location_id");
  const assignedTo = searchParams.get("assigned_to");
  const reportedBy = searchParams.get("reported_by");
  const categoryId = searchParams.get("category_id");
  const assetId = searchParams.get("asset_id");
  const slaBreached = searchParams.get("sla_breached");
  const search = searchParams.get("search");
  const dateFrom = searchParams.get("date_from");
  const dateTo = searchParams.get("date_to");
  const limit = Math.min(Number(searchParams.get("limit") ?? 100), 500);
  const onlyOpen = searchParams.get("only_open") === "true";
  // The list page asks for this: every open ticket however old, plus the newest
  // `limit` finished ones. A single newest-first limit drops old open tickets.
  const allOpen = searchParams.get("all_open") === "true";

  const build = () => supabase
    .from("facility_issues")
    .select(`
      *,
      location:locations(id, name, code),
      floor:location_floors(id, name),
      space_unit:space_units(id, name, code),
      asset:facility_assets(id, name, asset_code),
      category:facility_asset_categories!facility_issues_category_id_fkey(id, name, slug, scope, icon),
      reporter:users!facility_issues_reported_by_fkey(id, full_name),
      assignee:users!facility_issues_assigned_to_fkey(id, full_name, role)
    `)
    .order("created_at", { ascending: false })
    .order("id");

  let query = build();
  const filters: ((q: ReturnType<typeof build>) => ReturnType<typeof build>)[] = [];

  if (scope) filters.push((q) => q.eq("scope", scope));
  if (status.length) filters.push((q) => q.in("status", status));
  else if (onlyOpen) filters.push((q) => q.in("status", ["new", "acknowledged", "in_progress", "reopened"]));
  if (priority) filters.push((q) => q.eq("priority", priority));
  if (locationId) filters.push((q) => q.eq("location_id", locationId));
  let currentDbUserId: string | null = null;
  if (assignedTo === "me" || reportedBy === "me") {
    const { data: dbUser } = await supabase.from("users").select("id").eq("auth_id", user.id).single();
    currentDbUserId = dbUser?.id ?? null;
  }
  if (assignedTo === "me") {
    if (currentDbUserId) filters.push((q) => q.eq("assigned_to", currentDbUserId));
  } else if (assignedTo === "unassigned") {
    filters.push((q) => q.is("assigned_to", null));
  } else if (assignedTo) {
    filters.push((q) => q.eq("assigned_to", assignedTo));
  }
  if (reportedBy === "me") {
    if (currentDbUserId) filters.push((q) => q.eq("reported_by", currentDbUserId));
  } else if (reportedBy) {
    filters.push((q) => q.eq("reported_by", reportedBy));
  }
  if (categoryId) filters.push((q) => q.eq("category_id", categoryId));
  if (assetId) filters.push((q) => q.eq("asset_id", assetId));
  if (slaBreached === "true") filters.push((q) => q.eq("sla_breached", true));
  if (dateFrom) filters.push((q) => q.gte("created_at", dateFrom));
  if (dateTo) filters.push((q) => q.lte("created_at", dateTo));
  if (search) {
    const s = `%${search}%`;
    const orParts = [`title.ilike.${s}`, `issue_number.ilike.${s}`, `description.ilike.${s}`];
    // Also match comment text — comments live in facility_issue_events, not on
    // the issue row itself, so a matching comment pulls its parent issue into
    // the results even when the issue's own title/description don't match.
    const { data: matchingComments } = await supabase
      .from("facility_issue_events")
      .select("issue_id")
      .eq("event_type", "comment")
      .ilike("message", s);
    const commentIssueIds = [...new Set((matchingComments ?? []).map((c) => c.issue_id as string))];
    if (commentIssueIds.length > 0) {
      orParts.push(`id.in.(${commentIssueIds.join(",")})`);
    }
    filters.push((q) => q.or(orParts.join(",")));
  }

  for (const apply of filters) query = apply(query);

  const OPEN = ["new", "acknowledged", "in_progress", "reopened"];
  let data: unknown[] = [];
  let error: { message: string } | null = null;
  if (allOpen && status.length === 0) {
    const PAGE = 1000;
    for (let from = 0; !error; from += PAGE) {
      let openQuery = build().in("status", OPEN);
      for (const apply of filters) openQuery = apply(openQuery);
      const res = await openQuery.range(from, from + PAGE - 1);
      error = res.error;
      data.push(...(res.data ?? []));
      if ((res.data?.length ?? 0) < PAGE) break;
    }
    if (!error && !onlyOpen) {
      const res = await query.in("status", ["resolved", "closed"]).limit(limit);
      error = res.error;
      data = data.concat(res.data ?? []);
    }
  } else {
    const res = await query.limit(limit);
    error = res.error;
    data = res.data ?? [];
  }

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ data });
}

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase
    .from("users").select("id, full_name, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  const body = await request.json();
  const {
    task_type = "reported_problem",
    scope,
    category_id,
    location_id, floor_id, space_unit_id, asset_id,
    contract_id,           // optional: the customer (contract) this ticket is about
    title, description,
    priority = "medium",
    reported_via = "walk_in",
    reporter_name, reporter_email, reporter_phone,
    linked_feedback_id,
    assigned_to: delegateAssignedTo,   // delegated_task: the person being delegated to; reported_problem: optional override of the department in-charge
    additional_assignee_ids: additionalAssigneeIds,  // co-assignees, stored as collaborators
    due_date,                          // delegated_task only — manual TAT, required (D4)
    tat_hours: manualTatHours,         // reported_problem only — manual override of the computed TAT
    attachments,           // optional array of { file_url, file_path, file_type, caption }
  } = body;

  if (!title || typeof title !== "string" || title.trim() === "") {
    return NextResponse.json({ error: "Title is required" }, { status: 400 });
  }
  if (!location_id) return NextResponse.json({ error: "location_id is required" }, { status: 400 });
  if (!scope || !VALID_SCOPE.includes(scope)) {
    return NextResponse.json({ error: `scope is required. Use one of: ${VALID_SCOPE.join(", ")}` }, { status: 400 });
  }
  if (!VALID_PRIORITY.includes(priority)) {
    return NextResponse.json({ error: `Invalid priority. Use one of: ${VALID_PRIORITY.join(", ")}` }, { status: 400 });
  }
  if (!VALID_VIA.includes(reported_via)) {
    return NextResponse.json({ error: `Invalid reported_via` }, { status: 400 });
  }
  if (!VALID_TASK_TYPE.includes(task_type)) {
    return NextResponse.json({ error: `Invalid task_type. Use one of: ${VALID_TASK_TYPE.join(", ")}` }, { status: 400 });
  }
  if (manualTatHours != null && manualTatHours !== "" && (!isFinite(Number(manualTatHours)) || Number(manualTatHours) <= 0)) {
    return NextResponse.json({ error: "tat_hours must be a positive number" }, { status: 400 });
  }

  // Optional customer link. Only for reported problems (a delegated task is
  // internal work), and only a live contract at this ticket's own center.
  let ticketContractId: string | null = null;
  if (contract_id !== undefined && contract_id !== null && contract_id !== "") {
    if (task_type !== "reported_problem") {
      return NextResponse.json({ error: "A customer can only be set on a reported problem" }, { status: 400 });
    }
    if (typeof contract_id !== "string" || !/^[0-9a-f-]{36}$/i.test(contract_id)) {
      return NextResponse.json({ error: "Invalid customer" }, { status: 400 });
    }
    const { data: linked } = await supabase
      .from("contracts")
      .select("id, status, location_id")
      .eq("id", contract_id)
      .maybeSingle();
    const check = checkTicketContract(linked, location_id);
    if (!check.ok) return NextResponse.json({ error: check.error }, { status: 400 });
    ticketContractId = contract_id;
  }

  // Delegated tasks: required assignee + TAT, validated before any DB writes.
  let delegatedAssignee: { id: string; full_name: string; is_active: boolean } | null = null;
  if (task_type === "delegated_task") {
    if (!delegateAssignedTo) {
      return NextResponse.json({ error: "assigned_to is required when delegating a task" }, { status: 400 });
    }
    if (!due_date || isNaN(new Date(due_date).getTime())) {
      return NextResponse.json({ error: "due_date is required when delegating a task" }, { status: 400 });
    }
    const adminClient = createAdminClient();
    const { data: assignee } = await adminClient
      .from("users")
      .select("id, full_name, is_active")
      .eq("id", delegateAssignedTo)
      .single();
    if (!canDelegateTo(assignee)) {
      return NextResponse.json({ error: "Selected assignee is not an active user" }, { status: 403 });
    }
    delegatedAssignee = assignee;
  }

  // If an asset was linked, note when the reporter's chosen scope disagrees with
  // the asset's own registered category scope — a recurring mismatch on the same
  // asset means the *asset* is mis-categorized, not just this one ticket. Also
  // feeds the classifier below as a soft prior.
  let assetRegisteredScope: FacilityScope | null = null;
  if (asset_id) {
    const { data: assetRow } = await supabase
      .from("facility_assets")
      .select("category:facility_asset_categories(scope)")
      .eq("id", asset_id)
      .single();
    const assetCategory = assetRow?.category as unknown as { scope: FacilityScope } | null;
    assetRegisteredScope = assetCategory?.scope ?? null;
  }

  // Classifier runs unconditionally (server-authoritative re-check, dark by
  // default per docs/plans/facility-smart-routing.md Phase 3/4) for reported
  // problems only — delegated tasks already have an explicit assignee, not a
  // department-routing question. Recorded as telemetry regardless of the
  // facility_classifier_ui_enabled flag, which only gates the *client* UI.
  let classifierResult: ReturnType<typeof classify> | null = null;
  let suggestedCategoryId: string | null = null;
  if (task_type === "reported_problem") {
    classifierResult = classify(title, description, assetRegisteredScope ?? undefined);
    if (classifierResult.categorySlug) {
      const { data: suggestedCat } = await supabase
        .from("facility_asset_categories")
        .select("id")
        .eq("slug", classifierResult.categorySlug)
        .single();
      suggestedCategoryId = suggestedCat?.id ?? null;
    }
  }

  // Category autofill is a separate, explicit opt-in from the suggestion UI —
  // it changes who gets auto-assigned (see facility_category_autofill_enabled
  // in supabase/migrations/00367_facility_classifier_flags.sql). Only applies
  // when the reporter didn't already pick a category AND the classifier's
  // suggested scope agrees with what they actually chose — auto-filling a
  // category for a scope the reporter didn't pick would be incoherent.
  let effectiveCategoryId: string | null = category_id || null;
  if (!effectiveCategoryId && suggestedCategoryId && classifierResult?.scope === scope) {
    const { data: flagRow } = await supabase
      .from("app_settings")
      .select("value")
      .eq("key", "facility_category_autofill_enabled")
      .maybeSingle();
    if (flagRow?.value === "true") {
      effectiveCategoryId = suggestedCategoryId;
    }
  }

  // Look up category for SLA computation (optional — reporters may only pick scope)
  let slaSource: Parameters<typeof computeSlaTarget>[0] = {
    default_sla_critical_hrs: 0, default_sla_high_hrs: 0,
    default_sla_medium_hrs: 0, default_sla_low_hrs: 0,
  };
  let categoryDefaultAssigneeId: string | null = null;
  if (effectiveCategoryId) {
    const { data: category, error: catErr } = await supabase
      .from("facility_asset_categories")
      .select("id, scope, default_assignee_id, default_sla_critical_hrs, default_sla_high_hrs, default_sla_medium_hrs, default_sla_low_hrs")
      .eq("id", effectiveCategoryId)
      .single();
    if (catErr || !category) {
      return NextResponse.json({ error: "Category not found" }, { status: 404 });
    }
    slaSource = category;
    categoryDefaultAssigneeId = category.default_assignee_id ?? null;
  }

  const issueNumber = await generateIssueNumber(supabase, scope as FacilityScope);
  // Delegated tasks use the caller-supplied due date directly as the TAT — they
  // bypass computeSlaTarget() (category/priority-derived), which still runs
  // unchanged for reported_problem unless a manual TAT override was supplied.
  const hasManualTat = task_type === "reported_problem" && manualTatHours != null && manualTatHours !== "";
  const computedTatHours = task_type === "delegated_task"
    ? null // delegated tasks track TAT via due_date, not tat_hours
    : hasManualTat
      ? Number(manualTatHours)
      : (() => {
          const hoursMap: Record<FacilityIssuePriority, number> = {
            critical: Number(slaSource.default_sla_critical_hrs) || 2,
            high: Number(slaSource.default_sla_high_hrs) || 8,
            medium: Number(slaSource.default_sla_medium_hrs) || 24,
            low: Number(slaSource.default_sla_low_hrs) || 72,
          };
          return hoursMap[priority as FacilityIssuePriority];
        })();
  const slaTargetAt = task_type === "delegated_task"
    ? new Date(due_date).toISOString()
    : hasManualTat
      ? new Date(Date.now() + Number(manualTatHours) * 3600 * 1000).toISOString()
      : computeSlaTarget(slaSource, priority);
  const claimSlaTargetAt = computeClaimSlaTarget(priority);

  // Auto-assign, reported_problem only. Delegated tasks are assigned explicitly
  // (delegatedAssignee above), not via category/department defaults. Priority
  // order: category's default_assignee_id (most specific) → department head
  // for the ticket's scope (broader fallback) → left unassigned for manual claim.
  let autoAssignee: { id: string; full_name: string } | null = null;
  let departmentId: string | null = null;
  if (task_type === "reported_problem") {
    const adminClient = createAdminClient();
    if (categoryDefaultAssigneeId) {
      const { data: assignee } = await adminClient
        .from("users")
        .select("id, full_name")
        .eq("id", categoryDefaultAssigneeId)
        .eq("is_active", true)
        .single();
      autoAssignee = assignee ?? null;
      if (!autoAssignee) {
        // UUID set but user is inactive — alert admins so they fix the routing in /facility/settings
        notifyAdminsStaleAssignee({ categoryId: effectiveCategoryId!, issueNumber, issueTitle: title.trim() });
      }
    }
    // Looked up regardless of whether a category default already supplied autoAssignee —
    // department id is also needed below to seed roster members as collaborators.
    const { data: department } = await adminClient
      .from("facility_departments")
      .select("id, head_user_id, head:users!facility_departments_head_user_id_fkey(id, full_name, is_active)")
      .eq("scope", scope)
      .single();
    departmentId = department?.id ?? null;
    if (!autoAssignee) {
      const head = department?.head as unknown as { id: string; full_name: string; is_active: boolean } | null;
      if (head?.is_active) autoAssignee = { id: head.id, full_name: head.full_name };
    }
  }

  // A reporter who picked assignees in the wizard overrides the department's
  // in-charge; an invalid pick is ignored so routing falls back to the default.
  if (task_type === "reported_problem" && typeof delegateAssignedTo === "string" && delegateAssignedTo) {
    const { data: picked } = await createAdminClient()
      .from("users")
      .select("id, full_name, is_active")
      .eq("id", delegateAssignedTo)
      .single();
    if (picked && canDelegateTo(picked)) autoAssignee = { id: picked.id, full_name: picked.full_name };
  }

  const now = new Date().toISOString();
  const finalAssignee = delegatedAssignee ?? autoAssignee;
  const { data: issue, error } = await supabase
    .from("facility_issues")
    .insert({
      issue_number: issueNumber,
      task_type,
      scope,
      category_id: effectiveCategoryId,
      location_id,
      floor_id: floor_id || null,
      space_unit_id: space_unit_id || null,
      asset_id: asset_id || null,
      // Only written when a customer was chosen, so a ticket without one never
      // touches the column (keeps ticket creation working if this deploys before
      // migration 00621 is applied).
      ...(ticketContractId ? { contract_id: ticketContractId } : {}),
      title: title.trim(),
      description: description || null,
      priority,
      status: "new",
      reported_by: dbUser.id,
      reporter_name: reporter_name || null,
      reporter_email: reporter_email || null,
      reporter_phone: reporter_phone || null,
      reported_via,
      linked_feedback_id: linked_feedback_id || null,
      sla_target_at: slaTargetAt,
      claim_sla_target_at: claimSlaTargetAt,
      tat_hours: computedTatHours,
      tat_manual_override: hasManualTat,
      // Classifier telemetry — recorded regardless of facility_classifier_ui_enabled,
      // which only gates whether the reporter *saw* a suggestion. Never overrides
      // the reporter's actual scope/category above.
      suggested_scope: classifierResult?.scope ?? null,
      suggested_category_id: suggestedCategoryId,
      classifier_confidence: classifierResult && classifierResult.scope ? classifierResult.confidence : null,
      classifier_source: classifierResult?.scope ? "rule" : null,
      classifier_matched: classifierResult?.matchedTerms.length ? classifierResult.matchedTerms : null,
      user_accepted_suggestion: classifierResult?.scope ? classifierResult.scope === scope : null,
      detected_language: classifierResult?.detectedLanguage ?? null,
      ...(finalAssignee ? {
        assigned_to: finalAssignee.id,
        assigned_at: now,
        assigned_by: dbUser.id,
        claimed_at: now,
      } : {}),
    })
    .select(`
      *,
      location:locations(id, name, code),
      category:facility_asset_categories!facility_issues_category_id_fkey(id, name, slug, scope, icon)
    `)
    .single();

  if (error) {
    if (error.code === "23505") {
      // Race on issue_number — the caller can retry
      return NextResponse.json({ error: "Conflict — please retry" }, { status: 409 });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  // Auto-add the ticket's department roster as collaborators so they flow through
  // the existing notification pipeline (assignment, escalation, etc.) without any
  // separate notification logic. The assignee is excluded — already the primary
  // recipient via assigned_to, so adding them again would be a redundant row.
  if (departmentId) {
    const adminClient = createAdminClient();
    const { data: members } = await adminClient
      .from("facility_department_members")
      .select("user_id")
      .eq("department_id", departmentId);
    const collaboratorIds = (members ?? [])
      .map((m) => m.user_id as string)
      .filter((uid) => uid !== finalAssignee?.id);
    if (collaboratorIds.length > 0) {
      await adminClient
        .from("facility_issue_collaborators")
        .upsert(
          collaboratorIds.map((user_id) => ({ issue_id: issue.id, user_id, added_by: dbUser.id })),
          { onConflict: "issue_id,user_id", ignoreDuplicates: true }
        );
    }
  }

  // Co-assignees picked on creation: the first pick is assigned_to, the rest
  // join as collaborators so they get the same notifications and access.
  if (Array.isArray(additionalAssigneeIds) && additionalAssigneeIds.length > 0) {
    const adminClient = createAdminClient();
    const requested = [...new Set(additionalAssigneeIds.filter((id): id is string => typeof id === "string"))]
      .filter((id) => id !== finalAssignee?.id);
    const { data: activeUsers } = await adminClient
      .from("users")
      .select("id")
      .in("id", requested)
      .eq("is_active", true);
    const rows = (activeUsers ?? []).map((u) => ({ issue_id: issue.id, user_id: u.id as string, added_by: dbUser.id }));
    if (rows.length > 0) {
      await adminClient
        .from("facility_issue_collaborators")
        .upsert(rows, { onConflict: "issue_id,user_id", ignoreDuplicates: true });
    }
  }

  // Optional attachments uploaded ahead of issue creation
  if (Array.isArray(attachments) && attachments.length > 0) {
    const rows = attachments
      .filter((a) => a && a.file_url && a.file_path)
      .map((a) => ({
        issue_id: issue.id,
        file_url: a.file_url,
        file_path: a.file_path,
        file_type: a.file_type || "image",
        caption: a.caption || null,
        phase: "report",
        uploaded_by: dbUser.id,
      }));
    if (rows.length > 0) await supabase.from("facility_issue_attachments").insert(rows);
  }

  // Timeline + audit
  await logIssueEvent(supabase, {
    issueId: issue.id,
    eventType: "created",
    actorId: dbUser.id,
    actorLabel: dbUser.full_name,
    message: task_type === "delegated_task"
      ? `Delegated to ${delegatedAssignee?.full_name ?? "assignee"} by ${dbUser.full_name}`
      : `Reported via ${reported_via}`,
    payload: { priority, scope, category_id, task_type },
  });

  logAudit(supabase, {
    entityType: "facility_issue", entityId: issue.id, action: "create",
    performedBy: dbUser.id, changes: { record: { old: null, new: issue } },
  });

  if (assetRegisteredScope && assetRegisteredScope !== scope) {
    logAudit(supabase, {
      entityType: "facility_issue", entityId: issue.id, action: "asset_scope_mismatch",
      performedBy: dbUser.id,
      changes: { scope: { old: assetRegisteredScope, new: scope } },
    });
  }

  await notifyIssueAssignee(issue, {
    type: "created",
    priority,
    reportedBy: dbUser.full_name,
  });

  return NextResponse.json({ data: issue }, { status: 201 });
}
