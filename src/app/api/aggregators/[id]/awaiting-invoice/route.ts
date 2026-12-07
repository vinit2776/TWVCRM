import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { casesOnCombinedInvoices } from "@/lib/case-combined-billing";
import { awaitingInvoice, type AwaitingCaseInput } from "@/lib/vo-awaiting-invoice";
import { CASE_BILLING_SELECT } from "@/lib/case-billing";

const ALLOWED_ROLES = ["admin", "manager", "sales_rep", "office_admin", "accounts"];

/** GET: this aggregator's cases that have no invoice yet. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("role").eq("auth_id", user.id).single();
  if (!dbUser || !ALLOWED_ROLES.includes(dbUser.role)) return NextResponse.json({ error: "Access denied" }, { status: 403 });

  const admin = await createAdminClient();
  const { data: cases, error } = await admin
    .from("cases")
    .select(`id, case_number, client_name, client_company_name, status, rate, tenure_months, metadata, ${CASE_BILLING_SELECT}`)
    .eq("aggregator_id", id)
    .order("case_number", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const rows = (cases ?? []) as unknown as AwaitingCaseInput[];
  const { data: invoiced, error: invoiceError } = await admin
    .from("billing_statements")
    .select("case_id")
    .eq("statement_type", "vo_case")
    .is("voided_at", null)
    .in("case_id", rows.map((c) => c.id));
  if (invoiceError) return NextResponse.json({ error: invoiceError.message }, { status: 500 });

  const covered = await casesOnCombinedInvoices(admin, id);
  for (const s of invoiced ?? []) covered.add(s.case_id as string);

  return NextResponse.json({ data: awaitingInvoice(rows, covered) });
}
