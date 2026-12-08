/**
 * VO Renewal — PI generation, Razorpay link creation, reminder dispatch
 *
 * Called by the /api/cron/vo-renewal cron and by the webhook handler
 * when a renewal payment is received.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { resend, EMAIL_FROM, EMAIL_REPLY_TO } from "@/lib/mailer";
import { messaging } from "@/lib/whatsapp";
import { getCachedSettings } from "@/lib/app-settings-cache";
import { formatCurrency, formatDate } from "@/lib/utils";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import {
  addBrandHeader,
  addFooter,
  BRAND_TEAL,
  BRAND_DARK,
  COMPANY_NAME,
} from "@/lib/pdf-utils";
import { COMPANY_BANK_DETAILS, RAZORPAY_MAX_LINK_VALIDITY_SECONDS } from "@/lib/constants";
import { renewalRecipients, type RenewalRecipient } from "@/lib/renewal-recipients";
import { completeVoRenewal } from "@/lib/vo-renewal-completion";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface VoCaseForRenewal {
  id: string;
  case_number: string;
  client_name: string;
  client_company_name?: string | null;
  client_email?: string | null;
  client_phone?: string | null;
  client_gst_number?: string | null;
  rate: number;
  tenure_months: number;
  start_date: string;
  end_date: string;
  /** Agreed escalation applied to the license fee on renewal; 0 renews flat. */
  renewal_escalation_percentage?: number | null;
  purpose: string;
  // Routing inputs — see renewalRecipients(). Without these every notice went
  // to the end client, including on the 51 cases billed to a partner.
  aggregator_id?: string | null;
  bill_to?: "aggregator" | "client" | null;
  billing_profile_id?: string | null;
  payment_timing?: string | null;
  aggregator?: {
    name?: string | null;
    billing_method?: string | null;
    primary_email?: string | null;
    primary_phone?: string | null;
  } | null;
  renewal_billing_statement_id?: string | null;
  renewal_reminder_count?: number;
  renewal_grace_ends_at?: string | null;
  location?: { name: string; address?: string; city?: string; state?: string } | null;
}

export interface RenewalResult {
  statementId: string;
  razorpayLinkId: string;
  razorpayLinkUrl: string;
  emailSent: boolean;
  whatsAppSent: boolean;
}

// ---------------------------------------------------------------------------
// PI PDF generator
// ---------------------------------------------------------------------------

export function generateRenewalPI(params: {
  caseData: VoCaseForRenewal;
  piNumber: string;
  periodStart: string;
  periodEnd: string;
  dueDate: string;
  razorpayUrl?: string;
  /** Fee for the term before GST; defaults to renewalRate(caseData). */
  subtotal?: number;
}): Buffer {
  const { caseData, piNumber, periodStart, periodEnd, dueDate, razorpayUrl } = params;

  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  autoTable; // suppress unused import

  const marginLeft = 15;
  const marginRight = 15;
  const contentWidth = doc.internal.pageSize.getWidth() - marginLeft - marginRight;

  let y = addBrandHeader(doc);

  // Title
  doc.setFontSize(13);
  doc.setFont("helvetica", "bold");
  doc.setTextColor(BRAND_TEAL[0], BRAND_TEAL[1], BRAND_TEAL[2]);
  doc.text("PROFORMA INVOICE", marginLeft, y);
  y += 8;

  // Invoice meta
  doc.setFontSize(9);
  doc.setTextColor(BRAND_DARK[0], BRAND_DARK[1], BRAND_DARK[2]);
  const metaRows = [
    ["PI Number", piNumber],
    ["Date", formatDate(new Date().toISOString())],
    ["Due Date", formatDate(dueDate)],
    ["Period", `${formatDate(periodStart)} – ${formatDate(periodEnd)}`],
  ];
  metaRows.forEach(([label, value]) => {
    doc.setFont("helvetica", "bold");
    doc.text(`${label}:`, marginLeft, y);
    doc.setFont("helvetica", "normal");
    doc.text(value, marginLeft + 35, y);
    y += 5;
  });

  // Billed to
  y += 4;
  doc.setFont("helvetica", "bold");
  doc.setTextColor(BRAND_TEAL[0], BRAND_TEAL[1], BRAND_TEAL[2]);
  doc.text("BILLED TO", marginLeft, y);
  doc.setTextColor(BRAND_DARK[0], BRAND_DARK[1], BRAND_DARK[2]);
  doc.setFont("helvetica", "normal");
  y += 5;
  // Bill To names the party actually being invoiced. When that is an
  // aggregator the end client is still shown underneath, because an
  // aggregator holds many cases and the PI is ambiguous without it.
  const piRouting = renewalRecipients(caseData);
  const piBillingIsAggregator = piRouting.billing.kind === "aggregator";
  const billTo = piBillingIsAggregator
    ? [
        piRouting.billing.name,
        piRouting.billing.email || "",
        piRouting.billing.phone || "",
        `For: ${caseData.client_company_name || caseData.client_name}`,
        `Case: ${caseData.case_number}`,
      ].filter(Boolean)
    : [
        caseData.client_company_name || caseData.client_name,
        caseData.client_company_name ? caseData.client_name : "",
        caseData.client_email || "",
        caseData.client_phone || "",
        caseData.client_gst_number ? `GSTIN: ${caseData.client_gst_number}` : "",
      ].filter(Boolean);
  billTo.forEach((line) => {
    doc.text(line, marginLeft, y);
    y += 5;
  });

  // Line items table
  y += 6;
  const location = caseData.location;
  const locationName = location?.name ?? "The WorkVilla";
  const gstRate = 18;
  // Same helper the billing statement uses — the printed PI and the invoice
  // must never quote different amounts for the same renewal.
  const subtotal = params.subtotal ?? renewalRate(caseData);
  const gstAmount = Math.round(subtotal * gstRate) / 100;
  const cgst = gstAmount / 2;
  const sgst = gstAmount / 2;
  const total = subtotal + gstAmount;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (doc as any).autoTable({
    startY: y,
    head: [["#", "Description", "Amount (Rs.)"]],
    body: [
      [
        "1",
        `Virtual Office License Fee — Renewal\n${locationName}\n${formatDate(periodStart)} to ${formatDate(periodEnd)}`,
        formatCurrency(subtotal),
      ],
    ],
    foot: [
      ["", "CGST @ 9%", formatCurrency(cgst)],
      ["", "SGST @ 9%", formatCurrency(sgst)],
      ["", "Total", formatCurrency(total)],
    ],
    styles: { fontSize: 9, cellPadding: 3 },
    headStyles: { fillColor: BRAND_TEAL, textColor: [255, 255, 255] },
    footStyles: { fontStyle: "bold" },
    columnStyles: { 0: { cellWidth: 10 }, 2: { halign: "right", cellWidth: 35 } },
    margin: { left: marginLeft, right: marginRight },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let afterTable = (doc as any).lastAutoTable.finalY + 8;

  // Bank details
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(BRAND_TEAL[0], BRAND_TEAL[1], BRAND_TEAL[2]);
  doc.text("PAYMENT OPTIONS", marginLeft, afterTable);
  doc.setTextColor(BRAND_DARK[0], BRAND_DARK[1], BRAND_DARK[2]);
  doc.setFont("helvetica", "normal");
  afterTable += 5;

  const bankLines = [
    `Account Name: ${COMPANY_BANK_DETAILS.accountName}`,
    `Bank: ${COMPANY_BANK_DETAILS.bank}  Branch: ${COMPANY_BANK_DETAILS.branch}`,
    `Account No: ${COMPANY_BANK_DETAILS.accountNumber}  IFSC: ${COMPANY_BANK_DETAILS.ifscCode}`,
  ];
  bankLines.forEach((line) => {
    doc.text(line, marginLeft, afterTable);
    afterTable += 5;
  });

  if (razorpayUrl) {
    afterTable += 2;
    doc.setFont("helvetica", "bold");
    doc.text("Online Payment:", marginLeft, afterTable);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(0, 0, 200);
    const shortUrl = razorpayUrl.length > 60 ? razorpayUrl.slice(0, 57) + "…" : razorpayUrl;
    doc.text(shortUrl, marginLeft + 38, afterTable);
    doc.setTextColor(BRAND_DARK[0], BRAND_DARK[1], BRAND_DARK[2]);
  }

  addFooter(doc);
  void contentWidth; // used implicitly via autoTable margin

  return Buffer.from(doc.output("arraybuffer"));
}

// ---------------------------------------------------------------------------
// Create a billing statement for a VO renewal
// ---------------------------------------------------------------------------

/**
 * The license fee for the next term.
 *
 * Every agreement's renewal clause promised an escalation while
 * createRenewalBillingStatement billed caseData.rate flat, so each renewal
 * invoice contradicted the executed contract. The escalation is now an agreed
 * per-case figure (migration 00527) and this is the single place it is
 * applied — the renewal notice quotes this same function, so the number in the
 * email and the number on the invoice cannot drift apart.
 *
 * Rounded to whole rupees: a fee of Rs. 18,000 at 5% is Rs. 18,900, not
 * Rs. 18,900.0000001, and part-rupee line items read as errors on an invoice.
 */
export function renewalRate(caseData: {
  rate: number;
  renewal_escalation_percentage?: number | null;
}): number {
  const escalation = caseData.renewal_escalation_percentage ?? 0;
  if (!escalation || escalation <= 0) return caseData.rate;
  return Math.round(caseData.rate * (1 + escalation / 100));
}

export async function createRenewalBillingStatement(params: {
  adminSupabase: SupabaseClient;
  caseData: VoCaseForRenewal;
  periodStart: string;
  periodEnd: string;
  dueDate: string;
  piNumber: string;
  /** Fee for the term before GST, as offered by Start renewal. Defaults to renewalRate(caseData). */
  subtotal?: number;
}): Promise<string> {
  const { adminSupabase, caseData, periodStart, periodEnd, dueDate, piNumber } = params;

  const subtotal = params.subtotal ?? renewalRate(caseData);
  const gstRate = 18;
  const gstAmount = Math.round(subtotal * gstRate) / 100;
  const cgst = gstAmount / 2;
  const sgst = gstAmount / 2;
  const total = subtotal + gstAmount;

  const location = caseData.location;
  const locationName = location?.name ?? "The WorkVilla";

  const { data, error } = await adminSupabase
    .from("billing_statements")
    .insert({
      case_id: caseData.id,
      period_start: periodStart,
      period_end: periodEnd,
      due_date: dueDate,
      statement_type: "vo_renewal",
      fixed_amount: subtotal,
      usage_amount: 0,
      service_usage_amount: 0,
      booking_usage_amount: 0,
      subtotal,
      tax_percentage: gstRate,
      tax_amount: gstAmount,
      cgst_amount: cgst,
      sgst_amount: sgst,
      igst_amount: 0,
      total_amount: total,
      is_interstate: false,
      place_of_supply: "Tamil Nadu",
      buyer_gstin: caseData.client_gst_number ?? null,
      status: "finalized",
      finalized_at: new Date().toISOString(),
      line_items: [
        {
          type: "prepaid_rent",
          label: "Virtual Office Renewal",
          subtotal,
          items: [
            {
              description: `Virtual Office License Fee — Renewal · ${locationName} · ${formatDate(periodStart)} to ${formatDate(periodEnd)}`,
              quantity: 1,
              rate: subtotal,
              amount: subtotal,
            },
          ],
        },
      ],
      prepaid_month: new Date(periodStart).getMonth() + 1,
      prepaid_year: new Date(periodStart).getFullYear(),
      reference_note: piNumber,
    })
    .select("id")
    .single();

  if (error || !data) {
    throw new Error(`Failed to create renewal billing statement: ${error?.message}`);
  }
  return data.id;
}

// ---------------------------------------------------------------------------
// Create Razorpay payment link for a renewal
// ---------------------------------------------------------------------------

// Settings are stored as text, so "false" must not count as enabled.
function razorpayReady(settings: Record<string, string | null>): boolean {
  return settings.razorpay_enabled === "true" && !!settings.razorpay_key_id && !!settings.razorpay_key_secret;
}

/**
 * Whether renewal payment links can be made at all. Checked before a renewal
 * bill is raised, so a missing Razorpay setup never leaves a bill behind.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function renewalPaymentLinksAvailable(adminSupabase: any): Promise<boolean> {
  const settings = await getCachedSettings(adminSupabase, [
    "razorpay_enabled",
    "razorpay_key_id",
    "razorpay_key_secret",
  ]);
  return razorpayReady(settings);
}

export async function createRenewalRazorpayLink(params: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  adminSupabase: any;
  caseData: VoCaseForRenewal;
  statementId: string;
  totalAmount: number;
  dueDate: string;
  piNumber: string;
  /** Let Razorpay email/SMS the payer itself. Start renewal turns this off
   *  so the customer hears only through the channels a person ticked. */
  notifyCustomer?: boolean;
}): Promise<{ id: string; url: string }> {
  const { adminSupabase, caseData, statementId, totalAmount, piNumber } = params;
  const notifyCustomer = params.notifyCustomer ?? true;

  const settings = await getCachedSettings(adminSupabase, [
    "razorpay_enabled",
    "razorpay_key_id",
    "razorpay_key_secret",
  ]);
  if (!razorpayReady(settings)) {
    throw new Error("Razorpay is not configured");
  }

  // Max Razorpay validity, deliberately not tied to dueDate (a date-only due
  // date parses as 00:00 UTC, i.e. already half-way through the day in IST).
  const expireBy = Math.floor(Date.now() / 1000) + RAZORPAY_MAX_LINK_VALIDITY_SECONDS;
  const amountPaise = Math.round(totalAmount * 100);

  const payload = {
    amount: amountPaise,
    currency: "INR",
    description: `VO Renewal — ${piNumber} — ${caseData.client_name} — ${COMPANY_NAME}`,
    reference_id: `VO-${caseData.case_number}-${Date.now()}`,
    expire_by: expireBy,
    notify: { sms: notifyCustomer, email: notifyCustomer },
    reminder_enable: notifyCustomer,
    notes: {
      case_id: caseData.id,
      case_number: caseData.case_number,
      statement_id: statementId,
      type: "vo_renewal",
    },
    customer: (() => {
      // The payer, not the end client — otherwise a partner settling their
      // own invoice sees their client's name and contact on the receipt.
      const payer = renewalRecipients(caseData).billing;
      return {
        name: payer.name,
        email: payer.email || "",
        contact: payer.phone || "",
      };
    })(),
  };

  const auth = Buffer.from(
    `${settings.razorpay_key_id}:${settings.razorpay_key_secret}`
  ).toString("base64");

  const res = await fetch("https://api.razorpay.com/v1/payment_links", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Razorpay link creation failed: ${err}`);
  }

  const linkData = await res.json() as Record<string, unknown>;
  const link = { id: String(linkData.id), url: String(linkData.short_url) };

  // The webhook finds the statement a payment belongs to by this column.
  // Renewal links were only ever stored on the case, so a customer paying
  // one landed as "no matching entity" and nothing renewed.
  const { error: linkErr } = await adminSupabase
    .from("billing_statements")
    .update({ razorpay_payment_link_id: link.id, razorpay_payment_link_url: link.url })
    .eq("id", statementId);
  if (linkErr) {
    throw new Error(`Could not attach the payment link to the renewal bill: ${linkErr.message}`);
  }
  return link;
}

// ---------------------------------------------------------------------------
// Send renewal reminder email
// ---------------------------------------------------------------------------

export async function sendRenewalEmail(params: {
  caseData: VoCaseForRenewal;
  reminderNumber: number;
  isGraceNotice: boolean;
  piNumber: string;
  periodStart: string;
  periodEnd: string;
  totalAmount: number;
  razorpayUrl: string;
  pdfBuffer?: Buffer;
  /** Who this copy is addressed to. Defaults to the case's own client so
   *  existing callers keep working; the cron passes the routed party. */
  recipient?: RenewalRecipient;
  /** Extra addresses to copy in — used by the manual send. */
  cc?: string[];
}): Promise<boolean> {
  const { caseData, reminderNumber, isGraceNotice, piNumber, periodStart, periodEnd, totalAmount, razorpayUrl, pdfBuffer, cc } = params;

  const recipient: RenewalRecipient = params.recipient ?? {
    kind: "client",
    name: caseData.client_company_name || caseData.client_name,
    email: caseData.client_email ?? null,
    phone: caseData.client_phone ?? null,
  };

  if (!recipient.email) return false;

  // The end client is named throughout even when the aggregator is the one
  // being asked to pay — an aggregator holds many cases and the notice is
  // meaningless without saying which client it concerns.
  const clientName = caseData.client_company_name || caseData.client_name;
  const addressee = recipient.name;
  const toAggregator = recipient.kind === "aggregator";
  const location = caseData.location;
  const locationName = location?.name ?? "The WorkVilla";

  let subject: string;
  let urgencyLine: string;

  if (isGraceNotice) {
    subject = `Final Notice — VO Agreement Renewal · ${piNumber} · ${clientName}`;
    urgencyLine = `<p style="color:#dc2626;font-weight:bold;">Your Virtual Office Agreement expired on ${formatDate(caseData.end_date)}. You have a 7-day window to renew and keep your services uninterrupted. After this period the agreement will be lapsed and formal discontinuation procedures will begin.</p>`;
  } else {
    const labels = ["First", "Second", "Third", "Fourth"];
    subject = `${labels[reminderNumber - 1] ?? "Renewal"} Reminder — VO Agreement Renewal · ${piNumber} · ${clientName}`;
    urgencyLine = `<p>This is your <strong>${labels[reminderNumber - 1]?.toLowerCase() ?? "renewal"} reminder</strong> for your Virtual Office Agreement renewal.</p>`;
  }

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#1a1a1a">
      <div style="background:#0d9488;padding:20px 24px;border-radius:8px 8px 0 0">
        <h2 style="color:#fff;margin:0;font-size:18px">${COMPANY_NAME}</h2>
        <p style="color:#ccfbf1;margin:4px 0 0;font-size:13px">Virtual Office Agreement Renewal</p>
      </div>
      <div style="padding:24px;background:#fff;border:1px solid #e5e7eb;border-top:none;border-radius:0 0 8px 8px">
        <p>Dear ${addressee},</p>
        ${toAggregator ? `<p>The Virtual Office agreement for your referred client <strong>${clientName}</strong> is due for renewal.</p>` : ""}
        ${urgencyLine}
        <table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:14px">
          <tr style="background:#f0fdf4"><td style="padding:8px 12px;border:1px solid #d1fae5"><strong>PI Number</strong></td><td style="padding:8px 12px;border:1px solid #d1fae5">${piNumber}</td></tr>
          <tr><td style="padding:8px 12px;border:1px solid #e5e7eb"><strong>Location</strong></td><td style="padding:8px 12px;border:1px solid #e5e7eb">${locationName}</td></tr>
          <tr style="background:#f0fdf4"><td style="padding:8px 12px;border:1px solid #d1fae5"><strong>Renewal Period</strong></td><td style="padding:8px 12px;border:1px solid #d1fae5">${formatDate(periodStart)} – ${formatDate(periodEnd)}</td></tr>
          <tr><td style="padding:8px 12px;border:1px solid #e5e7eb"><strong>Amount Due</strong></td><td style="padding:8px 12px;border:1px solid #e5e7eb"><strong>Rs. ${totalAmount.toLocaleString("en-IN")} (incl. GST)</strong></td></tr>
        </table>
        <div style="text-align:center;margin:24px 0">
          <a href="${razorpayUrl}" style="background:#0d9488;color:#fff;padding:12px 28px;border-radius:6px;text-decoration:none;font-weight:bold;font-size:15px">Pay Now Online →</a>
        </div>
        <p style="font-size:13px;color:#6b7280">You can also pay via bank transfer:</p>
        <p style="font-size:12px;color:#374151;background:#f9fafb;padding:12px;border-radius:4px">
          ${Object.entries(COMPANY_BANK_DETAILS ?? {}).map(([k, v]) => `${k}: ${v}`).join(" &nbsp;|&nbsp; ")}
        </p>
        <p style="font-size:12px;color:#9ca3af;margin-top:20px">If you have already made the payment, please ignore this reminder or contact our accounts team at billing@theworkvilla.com</p>
      </div>
    </div>
  `;

  const attachments = pdfBuffer
    ? [{ filename: `${piNumber}.pdf`, content: pdfBuffer.toString("base64") }]
    : [];

  try {
    await resend.emails.send({
      from: EMAIL_FROM,
      replyTo: EMAIL_REPLY_TO,
      to: [recipient.email],
      cc: cc && cc.length ? cc : undefined,
      bcc: ["billing@theworkvilla.com"],
      subject,
      html,
      attachments,
    });
    return true;
  } catch (err) {
    console.error("[vo-renewal] Email send failed:", err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Send renewal reminder via WhatsApp
// ---------------------------------------------------------------------------

/**
 * Sends the renewal proforma over WhatsApp using the approved `gst_invoice_doc`
 * template ("Hi {{1}}, invoice {{2}} of Rs.{{3}} from The Work Villa is
 * attached. Click to pay: {{4}}."), which matches this message exactly.
 *
 * This previously used `vo_renewal_reminder` / `vo_renewal_final_notice`. Neither
 * was ever registered in MSG91, so every send failed with "template name does
 * not exist in en" — VO renewal reminders have never gone out over WhatsApp.
 *
 * `gst_invoice_doc` has a document header, so the PI PDF must be uploaded and
 * signed first. Callers already generate this buffer for the email attachment.
 * Note the approved template carries no "final notice" wording, so the grace
 * notice reads the same as the first reminder on WhatsApp; the escalation is
 * still conveyed by the email.
 */
export async function sendRenewalWhatsApp(params: {
  caseData: VoCaseForRenewal;
  isGraceNotice: boolean;
  piNumber: string;
  totalAmount: number;
  razorpayUrl: string;
  pdfBuffer?: Buffer;
  supabase: SupabaseClient;
  /** Who to message. Defaults to the case's own client. */
  recipient?: RenewalRecipient;
}): Promise<boolean> {
  const { caseData, piNumber, totalAmount, razorpayUrl, pdfBuffer, supabase } = params;
  const phone = params.recipient ? params.recipient.phone : caseData.client_phone;
  if (!phone) return false;

  if (!pdfBuffer) {
    console.warn(`[vo-renewal] No PI PDF for ${piNumber} — WhatsApp renewal skipped.`);
    return false;
  }

  const clientName = caseData.client_company_name || caseData.client_name;

  try {
    const storagePath = `vo-renewals/${caseData.id}/${piNumber.replace(/\//g, "-")}.pdf`;
    await supabase.storage
      .from("crm-documents")
      .upload(storagePath, pdfBuffer, { contentType: "application/pdf", upsert: true });

    const { data: signed } = await supabase.storage
      .from("crm-documents")
      .createSignedUrl(storagePath, 365 * 24 * 3600);

    const pdfUrl = signed?.signedUrl;
    if (!pdfUrl) {
      console.error(`[vo-renewal] Could not sign PI PDF URL for ${piNumber} — WhatsApp skipped.`);
      return false;
    }

    // Back on messaging.invoiceDocument() now that it takes the entity type
    // explicitly. It previously hardcoded "proposal", which would have broken
    // the delivery webhook's lead lookup for a VO case, so this call was
    // hand-rolled to get the tag right.
    const result = await messaging.invoiceDocument(
      phone,
      clientName,
      piNumber,
      // Template renders "Rs.{{3}}", so pass the bare number — the old code
      // passed "Rs. 12,000" here, which would have rendered "Rs.Rs. 12,000".
      totalAmount.toLocaleString("en-IN"),
      razorpayUrl,
      pdfUrl,
      { type: "case", id: caseData.id },
    );
    return result.success;
  } catch (err) {
    console.error("[vo-renewal] WhatsApp send failed:", err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Log a renewal reminder row
// ---------------------------------------------------------------------------

export async function logRenewalReminder(params: {
  adminSupabase: SupabaseClient;
  caseId: string;
  reminderNumber: number;
  statementId: string;
  razorpayLinkId: string;
  razorpayLinkUrl: string;
  emailSent: boolean;
  whatsAppSent: boolean;
  isGraceNotice: boolean;
}): Promise<void> {
  const { adminSupabase, ...row } = params;
  await adminSupabase.from("vo_renewal_reminders").insert({
    case_id: row.caseId,
    reminder_number: row.reminderNumber,
    billing_statement_id: row.statementId,
    razorpay_link_id: row.razorpayLinkId,
    razorpay_link_url: row.razorpayLinkUrl,
    email_sent: row.emailSent,
    whatsapp_sent: row.whatsAppSent,
    is_grace_notice: row.isGraceNotice,
  });
}

// ---------------------------------------------------------------------------
// Handle a successful renewal payment (called from webhook)
// ---------------------------------------------------------------------------

/**
 * Stamps the Razorpay reference on the statement, then hands off to the same
 * completion every other payment route uses (completeVoRenewal), so a link
 * payment and a recorded bank transfer renew a case identically and only once.
 */
export async function handleRenewalPayment(params: {
  adminSupabase: SupabaseClient;
  statementId: string;
  razorpayPaymentId: string;
  razorpayLinkId: string;
}): Promise<void> {
  const { adminSupabase, statementId, razorpayPaymentId, razorpayLinkId } = params;

  await adminSupabase
    .from("billing_statements")
    .update({
      payment_received_at: new Date().toISOString(),
      payment_reference: razorpayPaymentId,
      razorpay_payment_link_id: razorpayLinkId,
    })
    .eq("id", statementId);

  await completeVoRenewal(adminSupabase, { statementId, source: "razorpay_link" });
}
