import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { buildDamageInvoice, EXIT_ACCOUNTS_ROLES } from "@/lib/contract-exit";
import { getLiveExit } from "@/lib/contract-exit-server";
import { getLiveSettlement } from "@/lib/exit-settlement-server";
import { EXIT_DAMAGE_GST_PERCENT } from "@/lib/exit-guide";
import { mirrorInvoiceToStatement } from "@/lib/adhoc-invoice-mirror";
import { formatDate } from "@/lib/utils";

/**
 * POST /api/contracts/[id]/exit/damage-invoice — step 5: raise the GST invoice
 * for the claims the manager approved.
 *
 * Lines come from the approved claims only, never from the request, so the
 * invoice can't differ from what was approved. It is an ad-hoc invoice on the
 * exiting contract, mirrored into billing_statements like every other ad-hoc
 * invoice, so it reaches Receivables and the Tally Inbox, and accounts can use
 * the deposit against it. Nothing is sent to the customer: they were told by hand.
 */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: me } = await supabase.from("users").select("id, role, full_name").eq("auth_id", user.id).single();
  if (!me || !(EXIT_ACCOUNTS_ROLES as readonly string[]).includes(me.role)) {
    return NextResponse.json({ error: "Only accounts or an admin can raise the damages invoice." }, { status: 403 });
  }

  const admin = createAdminClient();
  const exit = await getLiveExit(admin, id);
  if (!exit) return NextResponse.json({ error: "No exit in progress for this contract." }, { status: 404 });
  if (await getLiveSettlement(admin, exit.id)) {
    return NextResponse.json({ error: "This exit has been sent for refund approval, so its steps are locked." }, { status: 409 });
  }
  if (!exit.claims_approved_at) return NextResponse.json({ error: "A manager hasn't approved the claims yet." }, { status: 409 });
  if (!exit.customer_informed_on) {
    return NextResponse.json({ error: "Record when and how the customer was told the charges first." }, { status: 409 });
  }
  if (exit.damage_invoice_id) return NextResponse.json({ error: "The damages invoice has already been raised." }, { status: 409 });

  const [{ data: chargeRows }, { data: contract }] = await Promise.all([
    admin.from("contract_exit_charges").select("charge_type, description, amount, approved_amount").eq("exit_id", exit.id).order("added_at"),
    admin.from("contracts").select("id, contract_number, lead_id").eq("id", id).single(),
  ]);
  if (!contract) return NextResponse.json({ error: "Contract not found" }, { status: 404 });
  const lines = buildDamageInvoice(
    ((chargeRows ?? []) as Array<{ charge_type: string; description: string; amount: number; approved_amount: number | null }>)
      .map((c) => ({ ...c, amount: Number(c.amount), approved_amount: c.approved_amount == null ? null : Number(c.approved_amount) })),
    EXIT_DAMAGE_GST_PERCENT,
  );
  if (lines.items.length === 0) return NextResponse.json({ error: "No approved claims to invoice." }, { status: 400 });

  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const title = `Exit damages · ${contract.contract_number}`;
  const { data: invoice, error } = await admin
    .from("proforma_invoices")
    .insert({
      lead_id: contract.lead_id,
      contract_id: contract.id,
      attribution_purpose: "other",
      attributed_at: now,
      attributed_by: me.id,
      title,
      primary_head: "other_income",
      items: lines.items,
      tax_percentage: EXIT_DAMAGE_GST_PERCENT,
      discount_percentage: 0,
      subtotal: lines.subtotal,
      tax_amount: lines.taxAmount,
      discount_amount: 0,
      total_amount: lines.total,
      due_date: today,
      // The customer was told by hand (step 5a); the CRM sends nothing.
      status: "sent",
      internal_notes: `Exit damages approved on the exit for ${contract.contract_number}. Customer told on ${formatDate(exit.customer_informed_on)} (${exit.customer_informed_how ?? "by hand"}). Settle against the deposit.`,
      created_by: me.id,
    })
    .select("id, invoice_number, proposal_id, case_id, lead_id, subtotal, tax_percentage, tax_amount, total_amount, due_date, title, items")
    .single();
  if (error || !invoice) return NextResponse.json({ error: error?.message ?? "Couldn't raise the invoice" }, { status: 500 });

  // Claim the step. If someone raised one meanwhile, take ours back out.
  const { data: claimed } = await admin
    .from("contract_exits")
    .update({ damage_invoice_id: invoice.id, updated_at: now })
    .eq("id", exit.id)
    .is("damage_invoice_id", null)
    .select("id");
  if (!claimed || claimed.length === 0) {
    await admin.from("proforma_invoices").delete().eq("id", invoice.id);
    return NextResponse.json({ error: "The damages invoice was raised meanwhile." }, { status: 409 });
  }

  let statementId: string | null = null;
  try {
    statementId = (await mirrorInvoiceToStatement(admin, invoice, { linkId: null, linkUrl: null })).statementId;
  } catch (e) {
    // The invoice stands; it reaches Receivables when it is next sent or paid.
    console.error("[exit damage invoice] statement mirror failed:", e);
  }

  logAudit(admin, {
    entityType: "contract", entityId: id, action: "exit_damage_invoice_raised", performedBy: me.id,
    changes: { invoice_number: { old: null, new: invoice.invoice_number }, subtotal: { old: null, new: lines.subtotal }, gst: { old: null, new: lines.taxAmount }, total: { old: null, new: lines.total } },
  });
  logAudit(admin, {
    entityType: "invoice", entityId: invoice.id, action: "create", performedBy: me.id,
    changes: { record: { old: null, new: { title, total_amount: lines.total, from: "exit damages" } } },
  });

  return NextResponse.json({ data: { invoice_id: invoice.id, invoice_number: invoice.invoice_number, statement_id: statementId, total: lines.total } }, { status: 201 });
}
