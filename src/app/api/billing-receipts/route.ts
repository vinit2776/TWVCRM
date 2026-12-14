import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { canRecordPayments, STATEMENT_PAYMENT_MODES, TDS_SECTIONS } from "@/lib/constants";
import { isFutureDate } from "@/lib/payment-dates";
import { finalizeBillingPayment } from "@/lib/billing-payment-settlement";
import { closeReportForRecordedPayment } from "@/lib/queries/close-report-on-payment";
import { cancelStatementPaymentLink } from "@/lib/razorpay-cancel-link";
import { validateAllocations, sortOldestFirst } from "@/lib/vo-receipt-allocation";
import { openInvoicesFor, RECEIPT_REFUSALS } from "@/lib/vo-receipt-server";

/**
 * One payment received from an aggregator or a customer, split across several of
 * their open invoices.
 *
 * GET  ?aggregator_id= | ?case_id=  the party's open invoices, oldest first
 * POST                              record the receipt and its split
 */
const party = z.object({
  aggregator_id: z.string().uuid().optional(),
  case_id: z.string().uuid().optional(),
}).refine((p) => !!p.aggregator_id !== !!p.case_id, "Give exactly one of aggregator_id or case_id");

const receiptSchema = z.object({
  amount: z.number().positive(),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  payment_mode: z.enum(STATEMENT_PAYMENT_MODES.map((m) => m.value) as [string, ...string[]]),
  reference: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(1000).optional(),
  // Sent once per dialog, so a double click records one receipt.
  idempotency_key: z.string().uuid(),
  allocations: z.array(z.object({
    statement_id: z.string().uuid(),
    amount: z.number().positive(),
    tds_amount: z.number().min(0).default(0),
    tds_section: z.enum(TDS_SECTIONS).nullable().optional(),
  })).min(1),
});

async function authorise() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const { data: dbUser } = await supabase.from("users").select("id, role, full_name").eq("auth_id", user.id).single();
  if (!dbUser || !canRecordPayments(dbUser.role)) {
    return { error: NextResponse.json({ error: "Only admin or accounts can record payments." }, { status: 403 }) };
  }
  return { supabase, dbUser, admin: createAdminClient() };
}

export async function GET(request: NextRequest) {
  const auth = await authorise();
  if (auth.error) return auth.error;
  const q = party.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!q.success) return NextResponse.json({ error: q.error.issues[0].message }, { status: 400 });
  return NextResponse.json({ data: sortOldestFirst(await openInvoicesFor(auth.admin, q.data)) });
}

export async function POST(request: NextRequest) {
  const auth = await authorise();
  if (auth.error) return auth.error;

  const body = await request.json().catch(() => null);
  const who = party.safeParse(body);
  const parsed = receiptSchema.safeParse(body);
  if (!who.success) return NextResponse.json({ error: who.error.issues[0].message }, { status: 400 });
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const receipt = parsed.data;
  if (isFutureDate(receipt.payment_date)) {
    return NextResponse.json({ error: "The payment date can't be in the future." }, { status: 400 });
  }

  // A repeat of a receipt already recorded must succeed quietly, so look before validating
  // balances that the first attempt has already reduced.
  const { data: existing } = await auth.admin
    .from("billing_receipts").select("id").eq("idempotency_key", receipt.idempotency_key).maybeSingle();
  if (existing) return NextResponse.json({ receipt_id: existing.id, duplicate: true });

  const open = await openInvoicesFor(auth.admin, who.data);
  const problems = validateAllocations(open, receipt.allocations, receipt.amount);
  if (problems.length > 0) return NextResponse.json({ error: problems.join(". ") }, { status: 400 });

  const { data: result, error } = await auth.admin.rpc("record_billing_receipt_atomic", {
    p_receipt: {
      ...who.data,
      amount: receipt.amount,
      payment_date: receipt.payment_date,
      payment_mode: receipt.payment_mode,
      reference: receipt.reference || null,
      notes: receipt.notes || null,
      recorded_by: auth.dbUser.id,
      idempotency_key: receipt.idempotency_key,
    },
    p_allocations: receipt.allocations,
  });
  const row = Array.isArray(result) ? result[0] : result;
  if (error || !row) return NextResponse.json({ error: error?.message ?? "Could not record the receipt" }, { status: 500 });
  if (!row.success) {
    const reason = RECEIPT_REFUSALS[row.error_code as string] ?? "The receipt was refused.";
    return NextResponse.json({ error: row.error_detail ? `${row.error_detail}: ${reason}` : reason }, { status: 409 });
  }
  if (row.duplicate) return NextResponse.json({ receipt_id: row.receipt_id, duplicate: true });

  // The money is recorded. What follows updates each invoice; a failure on one
  // is reported, and does not undo the receipt.
  const followUpFailures: string[] = [];
  const ids = receipt.allocations.map((a) => a.statement_id);
  const [{ data: statements }, { data: payments }] = await Promise.all([
    auth.admin.from("billing_statements")
      .select("id, statement_number, total_amount, payment_status, razorpay_payment_link_id")
      .in("id", ids),
    auth.admin.from("billing_payments").select("id, billing_statement_id").eq("receipt_id", row.receipt_id),
  ]);

  for (const s of statements ?? []) {
    try {
      const settled = await finalizeBillingPayment(auth.supabase, {
        statementId: s.id,
        statementTotalAmount: s.total_amount,
        previousPaymentStatus: s.payment_status,
        reason: "lump_sum_receipt",
        performedBy: auth.dbUser.id,
      });
      const payment = (payments ?? []).find((p) => p.billing_statement_id === s.id);
      if (payment) {
        await closeReportForRecordedPayment(auth.admin, { id: payment.id }, {
          id: auth.dbUser.id, role: auth.dbUser.role, full_name: auth.dbUser.full_name ?? "Accounts",
        });
      }
      // The link still asks for the full amount, so paying it now would overpay.
      if (s.razorpay_payment_link_id && !(await cancelStatementPaymentLink(auth.admin, s.razorpay_payment_link_id))) {
        followUpFailures.push(`${s.statement_number}: payment link could not be cancelled`);
      }
      logAudit(auth.supabase, {
        entityType: "billing_statement",
        entityId: s.id,
        action: "update",
        performedBy: auth.dbUser.id,
        changes: {
          payment_recorded: { old: null, new: `part of receipt ₹${receipt.amount} ref:${receipt.reference || "—"}` },
          payment_status: { old: s.payment_status, new: settled.paymentStatus },
        },
      });
    } catch (err) {
      console.error(`[billing-receipts] follow-up failed for statement ${s.id}:`, err instanceof Error ? err.message : err);
      followUpFailures.push(`${s.statement_number}: recorded, but its status needs checking`);
    }
  }

  return NextResponse.json({ receipt_id: row.receipt_id, warnings: followUpFailures }, { status: 201 });
}
