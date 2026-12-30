/** Server side of the Issues tab: what a customer has raised, and who takes a new one. */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { CustomerRef } from "@/lib/collection-calls-server";
import { isCallLogMissing } from "@/lib/collection-calls-server";
import { sortIssues, type CustomerIssue, type IssueContext } from "@/lib/collection-issues";
import { TICKET_CONTRACT_STATUSES, customerDisplayName } from "@/lib/facility/ticket-customer";

const BATCH = 100;
const chunks = <T,>(list: T[]) =>
  Array.from({ length: Math.ceil(list.length / BATCH) }, (_, i) => list.slice(i * BATCH, (i + 1) * BATCH));

function must<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
}

/** True once the call log can record what a call raised. */
export async function canLinkIssues(admin: SupabaseClient): Promise<boolean> {
  const { error } = await admin.from("collection_calls").select("issue_id, query_ids").limit(1);
  if (!error) return true;
  if (isCallLogMissing(error) || error.code === "42703") return false;
  throw new Error(error.message);
}

/** Every invoice of the customer, paid ones included: a query can outlive the payment. */
async function customerStatements(admin: SupabaseClient, ref: CustomerRef) {
  const found = new Map<string, string>();
  const collect = async (column: string, ids: string[]) => {
    for (const batch of chunks(ids)) {
      const rows = must(await admin.from("billing_statements").select("id, statement_number").in(column, batch));
      for (const r of (rows ?? []) as Array<{ id: string; statement_number: string | null }>) {
        found.set(r.id, r.statement_number ?? "invoice");
      }
    }
  };
  const idsOf = async (table: string, column: string) =>
    ((must(await admin.from(table).select("id").eq(column, ref.id)) ?? []) as Array<{ id: string }>).map((r) => r.id);

  if (ref.column === "lead_id") {
    await collect("contract_id", await idsOf("contracts", "lead_id"));
    await collect("proposal_id", await idsOf("proposals", "lead_id"));
    await collect("invoice_id", await idsOf("proforma_invoices", "lead_id"));
    await collect("booking_id", await idsOf("bookings", "lead_id"));
  } else {
    await collect(ref.column, [ref.id]);
    if (ref.column === "aggregator_id") await collect("case_id", await idsOf("cases", "aggregator_id"));
  }
  return found;
}

interface TaskRow {
  id: string;
  issue_number: string;
  title: string;
  status: string;
  created_at: string;
  assignee: { full_name: string } | null;
}
interface QueryRow {
  id: string;
  entity_id: string;
  status: string;
  created_at: string;
  audience: string;
  audience_user_ids: string[];
  messages: Array<{ body: string | null; created_at: string }>;
}
const TASK_SELECT = "id, issue_number, title, status, created_at, assignee:users!facility_issues_assigned_to_fkey(full_name)";
const DONE_TASK = ["resolved", "closed"];

async function customerIssues(admin: SupabaseClient, ref: CustomerRef, linked: boolean): Promise<CustomerIssue[]> {
  const callOfTask = new Map<string, string>();
  const callOfQuery = new Map<string, string>();
  if (linked) {
    const calls = must(await admin.from("collection_calls").select("id, issue_id, query_ids").eq(ref.column, ref.id));
    for (const c of (calls ?? []) as Array<{ id: string; issue_id: string | null; query_ids: string[] }>) {
      if (c.issue_id) callOfTask.set(c.issue_id, c.id);
      for (const q of c.query_ids ?? []) callOfQuery.set(q, c.id);
    }
  }

  const tasks = new Map<string, TaskRow>();
  const addTasks = async (column: string, ids: string[]) => {
    for (const batch of chunks(ids)) {
      const rows = must(await admin.from("facility_issues").select(TASK_SELECT).in(column, batch));
      for (const t of (rows ?? []) as unknown as TaskRow[]) tasks.set(t.id, t);
    }
  };
  if (ref.column === "lead_id") {
    const contracts = must(await admin.from("contracts").select("id").eq("lead_id", ref.id));
    await addTasks("contract_id", ((contracts ?? []) as Array<{ id: string }>).map((c) => c.id));
  }
  await addTasks("id", [...callOfTask.keys()]);

  const statements = await customerStatements(admin, ref);
  const queries: QueryRow[] = [];
  for (const batch of chunks([...statements.keys()])) {
    const rows = must(await admin.from("queries")
      .select("id, entity_id, status, created_at, audience, audience_user_ids, messages:query_messages(body, created_at)")
      .eq("entity_type", "billing_statement").in("entity_id", batch));
    queries.push(...((rows ?? []) as unknown as QueryRow[]));
  }

  const userIds = [...new Set(queries.flatMap((q) => (q.audience === "users" ? q.audience_user_ids : [])))];
  const names = new Map<string, string>();
  if (userIds.length) {
    const people = must(await admin.from("users").select("id, full_name").in("id", userIds));
    for (const p of (people ?? []) as Array<{ id: string; full_name: string }>) names.set(p.id, p.full_name);
  }

  return sortIssues([
    ...[...tasks.values()].map((t): CustomerIssue => ({
      type: "task",
      id: t.id,
      title: t.title,
      reference: t.issue_number,
      status: t.status,
      open: !DONE_TASK.includes(t.status),
      callId: callOfTask.get(t.id) ?? null,
      createdAt: t.created_at,
      assignee: t.assignee?.full_name ?? null,
      href: `/facility/issues/${t.id}`,
    })),
    ...queries.map((q): CustomerIssue => {
      const first = [...q.messages].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];
      return {
        type: "query",
        id: q.id,
        title: first?.body || "Query",
        reference: `Query on ${statements.get(q.entity_id) ?? "invoice"}`,
        status: q.status,
        open: q.status === "open",
        callId: callOfQuery.get(q.id) ?? null,
        createdAt: q.created_at,
        assignee: q.audience === "users" ? q.audience_user_ids.map((id) => names.get(id)).filter(Boolean).join(", ") || null : null,
        href: `/queries?open=${q.id}`,
      };
    }),
  ]);
}

export interface TaskTarget {
  customer: string;
  owner: { id: string; name: string } | null;
  locationId: string | null;
  /** The contract to file the task under, so it shows on the customer's page. */
  contractId: string | null;
  invoices: string[];
}

/** Where a task about these invoices goes. */
export async function taskTarget(admin: SupabaseClient, ref: CustomerRef, statementIds: string[]): Promise<TaskTarget> {
  const statements = (must(await admin.from("billing_statements")
    .select("statement_number, contract:contracts!billing_statements_contract_id_fkey(id, location_id), case:cases!billing_statements_case_id_fkey(client_name, client_company_name)")
    .in("id", statementIds)) ?? []) as unknown as Array<{
      statement_number: string | null;
      contract: { id: string; location_id: string | null } | null;
      case: { client_name: string; client_company_name: string | null } | null;
    }>;

  let contract = statements.find((s) => s.contract?.location_id)?.contract ?? null;
  let owner: TaskTarget["owner"] = null;
  let customer = "";

  if (ref.column === "lead_id") {
    const lead = must(await admin.from("leads")
      .select("first_name, last_name, company, owner:users!leads_assigned_to_fkey(id, full_name, is_active)")
      .eq("id", ref.id).maybeSingle()) as unknown as {
        first_name: string | null; last_name: string | null; company: string | null;
        owner: { id: string; full_name: string; is_active: boolean } | null;
      } | null;
    customer = customerDisplayName(lead);
    if (lead?.owner?.is_active) owner = { id: lead.owner.id, name: lead.owner.full_name };
    if (!contract) {
      const live = must(await admin.from("contracts").select("id, location_id")
        .eq("lead_id", ref.id).in("status", [...TICKET_CONTRACT_STATUSES])
        .not("location_id", "is", null).order("created_at", { ascending: false }).limit(1));
      contract = ((live ?? []) as Array<{ id: string; location_id: string | null }>)[0] ?? null;
    }
  } else if (ref.column === "aggregator_id" || ref.column === "booking_aggregator_id") {
    const table = ref.column === "aggregator_id" ? "aggregators" : "booking_aggregators";
    customer = (must(await admin.from(table).select("name").eq("id", ref.id).maybeSingle()) as { name: string } | null)?.name ?? "";
  }
  const client = statements.find((s) => s.case)?.case;

  return {
    customer: customer || client?.client_company_name || client?.client_name || "Customer",
    owner,
    locationId: contract?.location_id ?? null,
    contractId: contract?.id ?? null,
    invoices: statements.map((s) => s.statement_number).filter((n): n is string => !!n),
  };
}

export async function loadIssueContext(admin: SupabaseClient, ref: CustomerRef, statementIds: string[]): Promise<IssueContext> {
  const available = await canLinkIssues(admin);
  if (!available) return { available, owner: null, locationId: null, locations: [], people: [], issues: [] };

  const [target, issues] = await Promise.all([
    taskTarget(admin, ref, statementIds),
    customerIssues(admin, ref, available),
  ]);
  const locations = target.locationId
    ? []
    : ((must(await admin.from("locations").select("id, name").order("name")) ?? []) as Array<{ id: string; name: string }>);
  const people = target.owner
    ? []
    : ((must(await admin.from("users").select("id, full_name").eq("is_active", true)
        .in("role", ["sales_rep", "manager", "admin"]).order("full_name")) ?? []) as Array<{ id: string; full_name: string }>)
        .map((p) => ({ id: p.id, name: p.full_name }));

  return { available, owner: target.owner, locationId: target.locationId, locations, people, issues };
}
