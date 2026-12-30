import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { todayIST } from "@/lib/accounts-queue";
import { CALL_OUTCOMES, type CallOutcome } from "@/lib/collection-calls";
import {
  CALL_SELECT,
  STATEMENT_OWNER_SELECT,
  customerRefOf,
  isCallLogMissing,
  toCall,
  type StatementOwners,
} from "@/lib/collection-calls-server";
import { FOLLOW_UP_MARKER } from "@/lib/follow-up-email";

const ALLOWED_ROLES = ["admin", "manager", "accounts", "sales_rep"];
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
});

async function getActor() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const { data: actor } = await supabase.from("users").select("id, role, full_name").eq("auth_id", user.id).single();
  if (!actor || !ALLOWED_ROLES.includes(actor.role)) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  return { actor };
}

/** The one customer behind these statements, or an error response. */
async function customerOf(admin: Awaited<ReturnType<typeof createAdminClient>>, statementIds: string[]) {
  const { data, error } = await admin.from("billing_statements").select(STATEMENT_OWNER_SELECT).in("id", statementIds);
  if (error) return { error: NextResponse.json({ error: error.message }, { status: 500 }) };
  const rows = (data ?? []) as unknown as StatementOwners[];
  const refs = rows.map(customerRefOf);
  const ref = refs[0];
  if (!ref || rows.length !== new Set(statementIds).size) {
    return { error: NextResponse.json({ error: "An invoice was not found. Refresh the page." }, { status: 409 }) };
  }
  if (refs.some((r) => r?.id !== ref.id)) {
    return { error: NextResponse.json({ error: "These invoices belong to different customers" }, { status: 400 }) };
  }
  return { ref };
}

/** GET ?statementIds=a,b — one customer's calls, follow-up emails and automatic reminders. */
export async function GET(request: NextRequest) {
  const auth = await getActor();
  if (auth.error) return auth.error;

  const ids = z.array(uuid).min(1).max(50).safeParse(
    (request.nextUrl.searchParams.get("statementIds") || "").split(",").filter(Boolean),
  );
  if (!ids.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const admin = createAdminClient();
  const customer = await customerOf(admin, ids.data);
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
          .select("id, sent_at, stage_label, channel, recipient, status")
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
    reminders: reminders.data ?? [],
  });
}

/** POST — record one call. Entries are never edited; a correction is a new one. */
export async function POST(request: NextRequest) {
  const auth = await getActor();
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
  const customer = await customerOf(admin, input.statementIds);
  if (customer.error) return customer.error;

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

  return NextResponse.json({ data: toCall(data as unknown as Parameters<typeof toCall>[0]) });
}
