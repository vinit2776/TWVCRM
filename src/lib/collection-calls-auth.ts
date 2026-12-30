/** Who may use the call log, and which customer a set of invoices belongs to. */

import { NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { STATEMENT_OWNER_SELECT, customerRefOf, type StatementOwners } from "@/lib/collection-calls-server";

export const CALL_LOG_ROLES = ["admin", "manager", "accounts", "sales_rep"];

export async function getCallActor() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const { data: actor } = await supabase.from("users").select("id, role, full_name").eq("auth_id", user.id).single();
  if (!actor || !CALL_LOG_ROLES.includes(actor.role)) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  return { actor };
}

/** The one customer behind these statements, or an error response. */
export async function customerOfStatements(admin: ReturnType<typeof createAdminClient>, statementIds: string[]) {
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
