import { NextRequest, NextResponse } from "next/server";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { loadVoInvoices } from "@/lib/vo-invoices-server";
import {
  VO_INVOICE_STATUSES, matchesSearch, matchesStatusFilter, totalsFor, type VoInvoiceStatus,
} from "@/lib/vo-invoice-status";

const ALLOWED_ROLES = ["admin", "manager", "accounts", "sales_rep"];
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * GET /api/vo-invoices: every Virtual Office invoice with status, payments
 * (cash, TDS, mode, reference, who recorded it) and billed party.
 *
 * Filters: party (billed-party key), month (YYYY-MM, invoice date), invoice_type,
 * status (unsent|unpaid|partial|overdue|paid|written_off|cancelled), q (invoice,
 * case or customer). Totals cover the whole filtered set, not just the page.
 */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !ALLOWED_ROLES.includes(dbUser.role)) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }

  const q = request.nextUrl.searchParams;
  const status = q.get("status");
  if (status && !(VO_INVOICE_STATUSES as readonly string[]).includes(status)) {
    return NextResponse.json({ error: "Invalid status" }, { status: 400 });
  }
  const month = q.get("month");
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return NextResponse.json({ error: "Invalid month" }, { status: 400 });
  }
  const page = Math.max(1, Number(q.get("page") ?? 1) || 1);
  const limit = Math.min(100, Math.max(1, Number(q.get("limit") ?? 25) || 25));
  const party = q.get("party");
  const invoiceType = q.get("invoice_type");
  const search = q.get("q") ?? "";

  const today = new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
  try {
    // Admin client after the role check: the view spans every case and aggregator.
    const all = await loadVoInvoices(createAdminClient(), today);
    const filtered = all.filter(
      (r) =>
        (!party || r.party.key === party) &&
        (!month || r.invoice_date.startsWith(month)) &&
        (!invoiceType || r.invoice_type === invoiceType) &&
        matchesStatusFilter(r.state, status as VoInvoiceStatus | null) &&
        matchesSearch(
          { statement_number: r.statement_number, gst_invoice_number: r.gst_invoice_number, case_number: r.case_number, client_name: r.client_name, party_name: r.party.name },
          search
        )
    );
    return NextResponse.json({
      data: filtered.slice((page - 1) * limit, page * limit),
      totals: totalsFor(filtered.map((r) => r.state)),
      pagination: { page, limit, total: filtered.length, totalPages: Math.ceil(filtered.length / limit) },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Could not load invoices" }, { status: 500 });
  }
}
