import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { resend, EMAIL_FROM, EMAIL_REPLY_TO } from "@/lib/mailer";
import { logAudit } from "@/lib/audit";
import { logCommunication } from "@/lib/communications-log";
import { EMAIL_PATTERN, validateRecipients } from "@/lib/email-recipients";
import { fetchInvoiceAttachment, type ReminderAttachment } from "@/lib/reminder-invoice-attachment";
import { ensureStatementLink } from "@/lib/payment-link-guard";
import { totalPaid, balanceDue } from "@/lib/settlement";
import { buildStatementOfAccountPdf, loadStatementOfAccount } from "@/lib/statement-of-account-server";
import { currentFyStartYear, SOA_FY_COUNT } from "@/lib/statement-of-account";
import { followUpHtml, MAX_FOLLOW_UP_ATTACHMENTS, type FollowUpItem } from "@/lib/follow-up-email";

export const maxDuration = 60;

const ALLOWED_ROLES = ["admin", "manager", "accounts"];
const BILLING_BCC = "billing@theworkvilla.com";

const schema = z.object({
  statementIds: z.array(z.string().uuid()).min(1).max(50),
  to: z.array(z.string().regex(EMAIL_PATTERN, "Invalid email address")).min(1).max(10),
  cc: z.string().max(1000).optional(),
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(5000),
  attachIds: z.array(z.string().uuid()).max(MAX_FOLLOW_UP_ATTACHMENTS),
  statementFy: z.number().int().nullable(),
});

const LEAD = "lead:leads!";
const LEAD_COLS = "(id, first_name, last_name, company, email, phone, mobile)";

/**
 * POST — send the follow-up email accounts wrote on the receivables page, and
 * log it. Amounts, invoice numbers and pay links come from the books here,
 * never from the request.
 */
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: actor } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!actor || !ALLOWED_ROLES.includes(actor.role)) {
    return NextResponse.json({ error: "You do not have permission to send follow-up emails" }, { status: 403 });
  }

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || "Invalid request" }, { status: 400 });
  }
  const input = parsed.data;
  const cc = validateRecipients({ cc: input.cc });
  if (!cc.ok) return NextResponse.json({ error: cc.error }, { status: 400 });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("billing_statements")
    .select(`
      *,
      contract:contracts!billing_statements_contract_id_fkey(id, contract_number, billing_mode, ${LEAD}contracts_lead_id_fkey${LEAD_COLS}),
      proposal:proposals!billing_statements_proposal_id_fkey(id, proposal_number, ${LEAD}proposals_lead_id_fkey${LEAD_COLS}),
      invoice:proforma_invoices!billing_statements_invoice_id_fkey(id, invoice_number, ${LEAD}proforma_invoices_lead_id_fkey${LEAD_COLS}),
      booking:bookings!billing_statements_booking_id_fkey(id, booking_number, ${LEAD}bookings_lead_id_fkey${LEAD_COLS}),
      case:cases!billing_statements_case_id_fkey(id, bill_to, aggregator_id)
    `)
    .in("id", input.statementIds)
    .order("due_date", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the joined row is passed on to helpers that take it untyped
  const statements = (data || []) as any[];
  if (statements.length !== new Set(input.statementIds).size) {
    return NextResponse.json({ error: "An invoice was not found. Refresh the page." }, { status: 409 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const leadOf = (s: any) => s.contract?.lead ?? s.proposal?.lead ?? s.invoice?.lead ?? s.booking?.lead ?? null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const customerOf = (s: any): string =>
    s.case?.bill_to === "aggregator" && s.case.aggregator_id
      ? s.case.aggregator_id
      : leadOf(s)?.id ?? s.booking_aggregator_id ?? s.aggregator_id ?? s.case?.id ?? s.booking?.id ?? s.id;
  if (new Set(statements.map(customerOf)).size !== 1) {
    return NextResponse.json({ error: "These invoices belong to different customers" }, { status: 400 });
  }

  const { data: pays, error: payError } = await admin
    .from("billing_payments")
    .select("billing_statement_id, amount, tds_amount")
    .in("billing_statement_id", input.statementIds);
  // Without payments every balance would read as unpaid.
  if (payError) return NextResponse.json({ error: payError.message }, { status: 500 });
  const paidOf = (id: string) => Math.round(totalPaid((pays || []).filter((p) => p.billing_statement_id === id)));
  const numberOf = (s: { gst_invoice_number?: string | null; statement_number: string }) =>
    s.gst_invoice_number || s.statement_number;

  for (const s of statements) {
    const settled = balanceDue(s.total_amount, paidOf(s.id)) <= 0;
    if (settled || s.voided_at || !["finalized", "exported"].includes(s.status) || s.payment_status === "paid") {
      return NextResponse.json({ error: `${numberOf(s)} is no longer open. Refresh the page.` }, { status: 409 });
    }
    if (s.cancellation_requested_at) {
      return NextResponse.json({ error: `Cancellation is requested for ${numberOf(s)}, so it cannot be chased` }, { status: 409 });
    }
  }

  // Attachments first: nothing should be sent if a promised file cannot be made.
  const attachments: ReminderAttachment[] = [];
  for (const id of input.attachIds) {
    const s = statements.find((x) => x.id === id);
    if (!s) return NextResponse.json({ error: "Attachment is not one of the listed invoices" }, { status: 400 });
    const file = await fetchInvoiceAttachment(admin, s);
    if (!file) {
      return NextResponse.json({ error: `Could not attach ${numberOf(s)}. Untick it to send without it.` }, { status: 502 });
    }
    attachments.push(file);
  }

  const lead = leadOf(statements[0]);
  if (input.statementFy !== null) {
    const cur = currentFyStartYear();
    if (!lead?.id || input.statementFy > cur || input.statementFy <= cur - SOA_FY_COUNT) {
      return NextResponse.json({ error: "A statement of account is not available for this" }, { status: 400 });
    }
    try {
      const soa = await loadStatementOfAccount(admin, lead.id, input.statementFy);
      if (!soa) throw new Error("not found");
      attachments.push({
        filename: `Statement-of-Account-${soa.ledger.range.label.replace(/[^A-Za-z0-9]+/g, "-")}.pdf`,
        content: buildStatementOfAccountPdf(soa),
        contentType: "application/pdf",
      });
    } catch (e) {
      console.error("[follow-up] statement failed:", e instanceof Error ? e.message : e);
      return NextResponse.json({ error: "Could not build the statement of account. Untick it to send without it." }, { status: 502 });
    }
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "https://twv-crm.vercel.app";
  const items: FollowUpItem[] = [];
  for (const s of statements) {
    const paid = paidOf(s.id);
    let payLinkUrl: string | null = null;
    // Only existing links are checked (and renewed if expired); a follow-up never creates a first one.
    if (s.razorpay_payment_link_id) {
      const ref = s.contract?.contract_number ?? s.proposal?.proposal_number ?? s.invoice?.invoice_number ?? "";
      const link = await ensureStatementLink(admin, s, leadOf(s), appUrl, ref);
      if (link.outcome === "paid") {
        return NextResponse.json(
          { error: `The payment link for ${numberOf(s)} shows a payment that is not recorded yet. Check it before chasing.` },
          { status: 409 },
        );
      }
      if (paid === 0) payLinkUrl = link.url;
    }
    items.push({
      number: numberOf(s),
      dueDate: s.due_date,
      balance: Math.round(balanceDue(s.total_amount, paid)),
      payLinkUrl,
      partPaid: paid > 0,
    });
  }

  const html = followUpHtml(input.body, items);
  const ccList = cc.cc.filter((c) => !input.to.some((t) => t.toLowerCase() === c.toLowerCase()));
  let failure: string | null = null;
  try {
    const sent = await resend.emails.send({
      from: EMAIL_FROM,
      replyTo: EMAIL_REPLY_TO,
      to: input.to,
      cc: ccList.length > 0 ? ccList : undefined,
      bcc: BILLING_BCC,
      subject: input.subject,
      html,
      patient: true,
      attachments,
    });
    if (sent.error) failure = sent.error.message;
  } catch (e) {
    failure = e instanceof Error ? e.message : String(e);
  }

  await logCommunication(admin, {
    entityType: "billing_statement",
    // Lead history reads contract invoices, so log against one where there is one.
    entityId: (statements.find((s) => s.contract) ?? statements[0]).id,
    channel: "email",
    recipient: input.to.join(", "),
    cc: ccList,
    subject: input.subject,
    body: html,
    attachmentName: attachments.map((a) => a.filename).join(", ") || null,
    status: failure ? "failed" : "sent",
    errorMessage: failure,
    sentBy: actor.id,
  });
  for (const s of statements) {
    logAudit(admin, {
      entityType: "billing_statement",
      entityId: s.id,
      action: "update",
      performedBy: actor.id,
      changes: { follow_up_email: { old: null, new: failure ? "failed" : input.to.join(", ") } },
    });
  }

  if (failure) {
    console.error("[follow-up] send failed:", failure);
    return NextResponse.json({ error: "The email could not be sent. It is logged as failed." }, { status: 502 });
  }
  return NextResponse.json({ data: { to: input.to, cc: ccList, attachments: attachments.length } });
}
