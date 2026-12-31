import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/server";
import { withReminderDelivery } from "@/lib/reminder-delivery";
import { logAudit } from "@/lib/audit";
import { todayIST } from "@/lib/accounts-queue";
import { CALL_OUTCOMES, type CallOutcome } from "@/lib/collection-calls";
import { CALL_SELECT, isCallLogMissing, toCall } from "@/lib/collection-calls-server";
import { customerOfStatements, getCallActor } from "@/lib/collection-calls-auth";
import { canLinkIssues, taskTarget, type TaskTarget } from "@/lib/collection-issues-server";
import { raiseDisputeQueries, raiseTask } from "@/lib/collection-issues-raise";
import { ISSUE_KINDS, type IssueKind } from "@/lib/collection-issues";
import { FOLLOW_UP_MARKER } from "@/lib/follow-up-email";

/** Billing messages are not shown to sales, matching the lead's Activity tab. */
const MESSAGE_ROLES = ["admin", "manager", "accounts"];
const NOT_READY = "The call log is not switched on yet";

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const schema = z.object({
  statementIds: z.array(uuid).min(1).max(50),
  contactName: z.string().trim().min(1, "Say who you spoke to").max(120),
  contactPhone: z.string().trim().max(30).optional(),
  outcome: z.enum(Object.keys(CALL_OUTCOMES) as [CallOutcome, ...CallOutcome[]]),
  notes: z.string().trim().max(2000).optional(),
  promisedDate: date.optional(),
  promisedAmount: z.number().positive().max(100_000_000).optional(),
  nextCallDate: date.optional(),
  /** Service problem: the task to raise. */
  task: z.object({
    kind: z.enum(Object.keys(ISSUE_KINDS) as [IssueKind, ...IssueKind[]]),
    priority: z.enum(["low", "medium", "high", "critical"]).default("medium"),
    dueDate: date.optional(),
    assigneeId: uuid.optional(),
    locationId: uuid.optional(),
  }).optional(),
  /** Disputed bill: raise a query on each invoice. */
  raiseQuery: z.boolean().optional(),
});

/** GET ?statementIds=a,b — one customer's calls, follow-up emails and automatic reminders. */
export async function GET(request: NextRequest) {
  const auth = await getCallActor();
  if (auth.error) return auth.error;

  const ids = z.array(uuid).min(1).max(50).safeParse(
    (request.nextUrl.searchParams.get("statementIds") || "").split(",").filter(Boolean),
  );
  if (!ids.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const admin = createAdminClient();
  const customer = await customerOfStatements(admin, ids.data);
  if (customer.error) return customer.error;

  const seesMessages = MESSAGE_ROLES.includes(auth.actor.role);
  const [calls, emails, reminders] = await Promise.all([
    admin.from("collection_calls").select(CALL_SELECT)
      .eq(customer.ref.column, customer.ref.id).order("created_at", { ascending: false }).limit(100),
    seesMessages
      ? admin.from("communications_log")
          .select("id, created_at, subject, recipient, status, sender:users!communications_log_sent_by_fkey(full_name)")
          .eq("entity_type", "billing_statement").like("body", `${FOLLOW_UP_MARKER}%`).in("entity_id", ids.data)
      : Promise.resolve({ data: [], error: null }),
    seesMessages
      ? admin.from("billing_reminder_sends")
          .select("*")
          .in("billing_statement_id", ids.data).order("sent_at", { ascending: false }).limit(100)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (calls.error && !isCallLogMissing(calls.error)) {
    return NextResponse.json({ error: calls.error.message }, { status: 500 });
  }
  const failed = emails.error ?? reminders.error;
  if (failed) return NextResponse.json({ error: failed.message }, { status: 500 });

  return NextResponse.json({
    available: !calls.error,
    calls: (calls.data ?? []).map((c) => toCall(c as unknown as Parameters<typeof toCall>[0])),
    emails: emails.data ?? [],
    reminders: (await withReminderDelivery(admin, reminders.data ?? [])).map((r) => ({
      id: r.id, sent_at: r.sent_at, stage_label: r.stage_label, channel: r.channel,
      recipient: r.recipient, status: r.status, delivery_note: r.delivery_note,
    })),
  });
}

/** POST — record one call. Entries are never edited; a correction is a new one. */
export async function POST(request: NextRequest) {
  const auth = await getCallActor();
  if (auth.error) return auth.error;

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid request" }, { status: 400 });
  }
  const input = parsed.data;
  const today = todayIST();
  if (input.outcome === "promise" && (!input.promisedDate || input.promisedDate < today)) {
    return NextResponse.json({ error: "Enter the date they promised to pay, today or later" }, { status: 400 });
  }
  if (input.outcome === "callback" && !input.nextCallDate) {
    return NextResponse.json({ error: "Enter when to call back" }, { status: 400 });
  }
  if (input.nextCallDate && input.nextCallDate < today) {
    return NextResponse.json({ error: "The next call date is in the past" }, { status: 400 });
  }

  const admin = createAdminClient();
  const customer = await customerOfStatements(admin, input.statementIds);
  if (customer.error) return customer.error;

  // Everything that could stop a task or query is checked before the call is saved.
  const wantsTask = input.outcome === "service" && !!input.task;
  const wantsQuery = input.outcome === "dispute" && !!input.raiseQuery;
  let target: TaskTarget | null = null;
  let locationId: string | null = null;
  let assigneeId: string | null = null;
  if (wantsTask || wantsQuery) {
    if (!input.notes) return NextResponse.json({ error: "Write what they said in the notes" }, { status: 400 });
    if (!(await canLinkIssues(admin))) return NextResponse.json({ error: "Raising issues is not switched on yet" }, { status: 503 });
    target = await taskTarget(admin, customer.ref, input.statementIds);
  }
  if (wantsTask) {
    locationId = target!.locationId ?? input.task!.locationId ?? null;
    if (!locationId) return NextResponse.json({ error: "Choose the centre" }, { status: 400 });
    if (input.task!.kind === "sales") {
      assigneeId = target!.owner?.id ?? input.task!.assigneeId ?? null;
      if (!assigneeId) return NextResponse.json({ error: "Choose who should sort this out" }, { status: 400 });
      if (!input.task!.dueDate || input.task!.dueDate < today) {
        return NextResponse.json({ error: "Enter the date to sort it out by, today or later" }, { status: 400 });
      }
    }
  }

  const promise = input.outcome === "promise";
  const { data, error } = await admin
    .from("collection_calls")
    .insert({
      [customer.ref.column]: customer.ref.id,
      contact_name: input.contactName,
      contact_phone: input.contactPhone || null,
      outcome: input.outcome,
      notes: input.notes || null,
      statement_ids: input.statementIds,
      promised_date: promise ? input.promisedDate : null,
      promised_amount: promise ? input.promisedAmount ?? null : null,
      next_call_date: promise ? null : input.nextCallDate ?? null,
      created_by: auth.actor.id,
    })
    .select(CALL_SELECT)
    .single();
  if (error) {
    return NextResponse.json(
      { error: isCallLogMissing(error) ? NOT_READY : error.message },
      { status: isCallLogMissing(error) ? 503 : 500 },
    );
  }

  for (const id of input.statementIds) {
    logAudit(admin, {
      entityType: "billing_statement",
      entityId: id,
      action: "update",
      performedBy: auth.actor.id,
      changes: { collection_call: { old: null, new: CALL_OUTCOMES[input.outcome] } },
    });
  }

  // The call is saved whatever happens next; a failure is reported, not rolled back.
  const warnings: string[] = [];
  let raised = "";
  const links: { issue_id?: string; query_ids?: string[] } = {};
  if (wantsTask) {
    const task = await raiseTask(admin, {
      target: target!,
      kind: input.task!.kind,
      locationId: locationId!,
      priority: input.task!.priority,
      assigneeId,
      dueDate: input.task!.dueDate,
      notes: input.notes!,
      contactName: input.contactName,
      contactPhone: input.contactPhone,
      loggedBy: auth.actor.full_name,
    });
    if (task) {
      links.issue_id = task.id;
      raised = `Task ${task.number} raised`;
    } else {
      warnings.push("The call is saved, but the task was not raised. Raise it under Tasks / Work Orders.");
    }
  }
  if (wantsQuery) {
    const ids = await raiseDisputeQueries(admin, {
      statementIds: input.statementIds,
      ownerId: target!.owner?.id ?? null,
      notes: input.notes!,
    });
    links.query_ids = ids;
    if (ids.length) raised = ids.length === 1 ? "Query raised" : `${ids.length} queries raised`;
    if (ids.length < input.statementIds.length) {
      warnings.push("The call is saved, but not every query was raised. Raise the rest on the invoice.");
    }
  }
  if (links.issue_id || links.query_ids?.length) {
    const { error: linkError } = await admin.from("collection_calls").update(links).eq("id", data.id);
    if (linkError) console.error("[collection-calls] call not linked:", linkError.message);
  }

  return NextResponse.json({
    data: toCall(data as unknown as Parameters<typeof toCall>[0]),
    raised: raised || undefined,
    warning: warnings.join(" ") || undefined,
  });
}
