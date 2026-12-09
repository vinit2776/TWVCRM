import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { revenueLocation, revenueStream, type RevenueStatement } from "@/lib/invoice-receipts";

/**
 * GET /api/dashboard/revenue-pulse?location_id=<uuid>
 * Returns this-month vs same-period-last-month revenue, broken down by
 * stream: contracts (cash received on contract and proposal invoices, plus
 * verified contract_payments), other invoices (ad-hoc, Virtual Office),
 * bookings (verified booking_payments), prepaid (prepaid_purchases).
 * Security deposits are not counted.
 *
 * Access: admin, manager, accounts.
 */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const adminSupabase = await createAdminClient();
  const { data: dbUser } = await adminSupabase
    .from("users")
    .select("id, role")
    .eq("auth_id", user.id)
    .single();

  if (!dbUser || !["admin", "manager", "accounts"].includes(dbUser.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const locationId = request.nextUrl.searchParams.get("location_id");

  const now = new Date();
  const dayOfMonth = now.getDate();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const sameDayLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, dayOfMonth);

  const fmt = (d: Date) => d.toISOString().split("T")[0];

  // Helper: sum amount of a column across rows.
  const sum = <T extends Record<string, unknown>>(rows: T[] | null | undefined, key: keyof T) =>
    (rows ?? []).reduce((s, r) => s + Number(r[key] ?? 0), 0);

  const contractsThisQ = adminSupabase
    .from("contract_payments")
    .select("amount, payment_date, status, contract:contracts(lead:leads(location_id))")
    .eq("status", "verified")
    .gte("payment_date", fmt(startOfMonth))
    .lte("payment_date", fmt(now));

  const contractsLastQ = adminSupabase
    .from("contract_payments")
    .select("amount, payment_date, status, contract:contracts(lead:leads(location_id))")
    .eq("status", "verified")
    .gte("payment_date", fmt(startOfLastMonth))
    .lte("payment_date", fmt(sameDayLastMonth));

  const statementSelect =
    "amount, billing_statement:billing_statements!billing_payments_billing_statement_id_fkey(" +
    "created_via, contract_id, proposal_id, " +
    "contract:contracts!billing_statements_contract_id_fkey(location_id, lead:leads!contracts_lead_id_fkey(location_id)), " +
    "proposal:proposals!billing_statements_proposal_id_fkey(location_id), " +
    "invoice:proforma_invoices!billing_statements_invoice_id_fkey(contract_id, attribution_purpose, lead:leads!proforma_invoices_lead_id_fkey(location_id)), " +
    "case:cases!billing_statements_case_id_fkey(location_id), " +
    "lead:leads!billing_statements_lead_id_fkey(location_id))";

  const invoicesThisQ = adminSupabase
    .from("billing_payments")
    .select(statementSelect)
    .gte("payment_date", fmt(startOfMonth))
    .lte("payment_date", fmt(now));

  const invoicesLastQ = adminSupabase
    .from("billing_payments")
    .select(statementSelect)
    .gte("payment_date", fmt(startOfLastMonth))
    .lte("payment_date", fmt(sameDayLastMonth));

  const bookingsThisQ = adminSupabase
    .from("booking_payments")
    .select("amount, status, booking:bookings(location_id, booking_date)")
    .eq("status", "verified")
    .gte("created_at", startOfMonth.toISOString())
    .lte("created_at", now.toISOString());

  const bookingsLastQ = adminSupabase
    .from("booking_payments")
    .select("amount, status, booking:bookings(location_id, booking_date)")
    .eq("status", "verified")
    .gte("created_at", startOfLastMonth.toISOString())
    .lte("created_at", sameDayLastMonth.toISOString());

  const prepaidThisQ = adminSupabase
    .from("prepaid_purchases")
    .select("total_amount, payment_status, location_id, purchase_date")
    .eq("payment_status", "paid")
    .gte("purchase_date", fmt(startOfMonth))
    .lte("purchase_date", fmt(now));

  const prepaidLastQ = adminSupabase
    .from("prepaid_purchases")
    .select("total_amount, payment_status, location_id, purchase_date")
    .eq("payment_status", "paid")
    .gte("purchase_date", fmt(startOfLastMonth))
    .lte("purchase_date", fmt(sameDayLastMonth));

  const [
    { data: ct },
    { data: cl },
    { data: bt },
    { data: bl },
    { data: pt },
    { data: pl },
    invoicesThis,
    invoicesLast,
  ] = await Promise.all([
    contractsThisQ,
    contractsLastQ,
    bookingsThisQ,
    bookingsLastQ,
    prepaidThisQ,
    prepaidLastQ,
    invoicesThisQ,
    invoicesLastQ,
  ]);

  // A failed read must not show as a month with no invoice money.
  const invoiceError = invoicesThis.error || invoicesLast.error;
  if (invoiceError) {
    console.error("[dashboard/revenue-pulse]", invoiceError.message);
    return NextResponse.json({ error: "Could not load revenue" }, { status: 500 });
  }

  type CP = { amount: number | string | null; contract: { lead: { location_id: string | null } | null } | null };
  type BP = { amount: number | string | null; booking: { location_id: string | null } | null };
  type PP = { total_amount: number | string | null; location_id: string | null };

  const filterByLoc = <
    T extends Record<string, unknown>,
  >(rows: T[] | null | undefined, getLoc: (r: T) => string | null) => {
    if (!locationId) return rows ?? [];
    return (rows ?? []).filter((r) => getLoc(r) === locationId);
  };

  const cThis = sum(
    filterByLoc(ct as unknown as CP[] | null, (r) => r.contract?.lead?.location_id ?? null) as CP[],
    "amount"
  );
  const cLast = sum(
    filterByLoc(cl as unknown as CP[] | null, (r) => r.contract?.lead?.location_id ?? null) as CP[],
    "amount"
  );
  const bThis = sum(
    filterByLoc(bt as unknown as BP[] | null, (r) => r.booking?.location_id ?? null) as BP[],
    "amount"
  );
  const bLast = sum(
    filterByLoc(bl as unknown as BP[] | null, (r) => r.booking?.location_id ?? null) as BP[],
    "amount"
  );
  const pThis = sum(
    filterByLoc(pt as unknown as PP[] | null, (r) => r.location_id) as PP[],
    "total_amount"
  );
  const pLast = sum(
    filterByLoc(pl as unknown as PP[] | null, (r) => r.location_id) as PP[],
    "total_amount"
  );

  type IP = { amount: number | string | null; billing_statement: RevenueStatement | null };
  const sumInvoices = (rows: IP[], stream: "contracts" | "other_invoices") =>
    sum(
      filterByLoc(rows, (r) => revenueLocation(r.billing_statement)).filter(
        (r) => revenueStream((r as IP).billing_statement) === stream
      ) as IP[],
      "amount"
    );
  const thisRows = (invoicesThis.data ?? []) as unknown as IP[];
  const lastRows = (invoicesLast.data ?? []) as unknown as IP[];
  const contractsThis = cThis + sumInvoices(thisRows, "contracts");
  const contractsLast = cLast + sumInvoices(lastRows, "contracts");
  const otherThis = sumInvoices(thisRows, "other_invoices");
  const otherLast = sumInvoices(lastRows, "other_invoices");

  const totalThis = contractsThis + otherThis + bThis + pThis;
  const totalLast = contractsLast + otherLast + bLast + pLast;
  const change = totalLast > 0 ? Math.round(((totalThis - totalLast) / totalLast) * 100) : null;

  const round = (n: number) => Math.round(n);

  return NextResponse.json({
    data: {
      total_mtd: round(totalThis),
      total_last_mtd: round(totalLast),
      change_pct: change,
      streams: {
        contracts: { current: round(contractsThis), previous: round(contractsLast) },
        other_invoices: { current: round(otherThis), previous: round(otherLast) },
        bookings: { current: round(bThis), previous: round(bLast) },
        prepaid: { current: round(pThis), previous: round(pLast) },
      },
    },
  });
}
