import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { loadAddonMissedBilling } from "@/lib/addon-missed-billing-server";
import { addonBillingMarker } from "@/lib/addon-missed-billing";
import { AUTO_ATTRIBUTION_PURPOSE } from "@/lib/adhoc-contract-attach";

/** Same roles that manage a contract's add-ons. */
const RAISE_ROLES = ["admin", "manager", "sales_rep"];
const DUE_IN_DAYS = 7;

/**
 * GET — the months of each add-on that an already-issued rent invoice did not
 * carry, with what is owed for them. Read-only; sends nothing.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const report = await loadAddonMissedBilling(createAdminClient(), id);
  return NextResponse.json({ data: report });
}

const postSchema = z.object({
  addon_id: z.string().uuid(),
  /** YYYY-MM of the month to bill, as returned by GET. */
  month_key: z.string().regex(/^\d{4}-\d{2}$/),
});

/**
 * POST — raise the missed share as an ad-hoc invoice on this contract. The
 * amount is recomputed here, never taken from the request. The invoice is
 * created as a draft with no payment link and nobody is messaged: staff review
 * it and send it from the invoice page, and from then on it is chased in
 * Receivables like any ad-hoc invoice.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser || !RAISE_ROLES.includes(dbUser.role)) {
    return NextResponse.json({ error: "Only admins, managers and sales reps can raise this invoice." }, { status: 403 });
  }

  const parsed = postSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

  const admin = createAdminClient();
  const { data: contract } = await admin
    .from("contracts")
    .select("id, lead_id, contract_number")
    .eq("id", id)
    .maybeSingle();
  if (!contract?.lead_id) return NextResponse.json({ error: "Contract not found" }, { status: 404 });

  const report = await loadAddonMissedBilling(admin, id);
  const row = report.rows.find((r) => r.addon_id === parsed.data.addon_id && r.month_key === parsed.data.month_key);
  if (!row) {
    return NextResponse.json({ error: "Nothing is left to bill for that add-on and month." }, { status: 404 });
  }
  if (row.raised_invoice_number) {
    return NextResponse.json({ error: `Already raised as ${row.raised_invoice_number}.` }, { status: 409 });
  }

  const title = `Pro-Rata ${row.addon_description} (${row.period_label})`;
  const due = new Date(Date.now() + DUE_IN_DAYS * 86_400_000).toISOString().slice(0, 10);
  const marker = addonBillingMarker(row.addon_id, row.month_key);
  const internalNotes = `${row.addon_description} was added after ${row.statement_number ?? "the rent invoice"} was issued, so those ${row.days} days were not billed. ${marker}`;

  // invoice_number is assigned by the DB trigger, as in POST /api/invoices.
  const { data: invoice, error } = await admin
    .from("proforma_invoices")
    .insert({
      lead_id: contract.lead_id,
      contract_id: id,
      attribution_purpose: AUTO_ATTRIBUTION_PURPOSE,
      attributed_at: new Date().toISOString(),
      attributed_by: dbUser.id,
      title,
      // Left for accounts to classify, as the "I don't know" choice does on the invoice form.
      primary_head: null,
      items: [{ description: title, quantity: 1, unit: "month", unit_price: row.subtotal, total: row.subtotal }],
      status: "draft",
      subtotal: row.subtotal,
      tax_percentage: row.tax_percentage,
      tax_amount: row.tax,
      discount_percentage: 0,
      discount_amount: 0,
      total_amount: row.total,
      due_date: due,
      internal_notes: internalNotes,
      created_by: dbUser.id,
    })
    .select("id, invoice_number, total_amount")
    .single();
  if (error || !invoice) return NextResponse.json({ error: error?.message ?? "Could not create the invoice" }, { status: 500 });

  logAudit(supabase, {
    entityType: "contract",
    entityId: id,
    action: "invoice_attributed",
    performedBy: dbUser.id,
    changes: {
      invoice_number: { old: null, new: invoice.invoice_number },
      amount: { old: null, new: row.total },
      addon_prorata: { old: null, new: `${row.addon_description} ${row.period_label}` },
    },
  });
  logAudit(supabase, {
    entityType: "invoice",
    entityId: invoice.id,
    action: "create",
    performedBy: dbUser.id,
    changes: { record: { old: null, new: invoice } },
  });

  return NextResponse.json({ data: invoice }, { status: 201 });
}
