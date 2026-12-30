import { NextRequest, NextResponse } from "next/server";
import { rejectIfBookingPiStatement } from "@/lib/booking-pi-statement-server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { resend, EMAIL_FROM, EMAIL_REPLY_TO } from "@/lib/mailer";
import { generateGstInvoicePDF, type GstInvoiceData } from "@/lib/gst-invoice-generator";
import { annexureFromSections } from "@/lib/electricity-annexure";
import { buildPaidGstInvoiceEmail } from "@/lib/gst-invoice-email";
import { sendWarnings } from "@/lib/send-warnings";
import type { SendPreview } from "@/lib/send-preview";
import { logAudit } from "@/lib/audit";
import { routeGstGenerationToTally, isCrmGstEnabled, isTallyIssuanceActive } from "@/lib/tally/enqueue";
import { resolveHsnCode } from "@/lib/e-invoice/sac-codes";
import { resolveLineItemQty, resolveLineItemRate, withProrationBreakdown } from "@/lib/billing-pdf-utils";
import { computeGstAndRounding } from "@/lib/gst-math";
import { invoiceAttachments, mergeSupportingDocuments } from "@/lib/reimbursement-supporting-docs";
import { usageLine, toUsageLineInput, type UsageChargeRow } from "@/lib/booking-usage-line";

export const maxDuration = 30;

/**
 * POST /api/billing-statements/[id]/generate-gst-invoice
 *
 * Generates and sends the official GST tax invoice after payment is confirmed.
 * Called:
 *  - Automatically by the Razorpay webhook after online payment (no auth needed — called server-to-server)
 *  - Manually by accounts/admin after recording an offline payment
 *
 * If called with { skipAuth: true } in the body it bypasses session auth (webhook use).
 * If called from the browser, normal session auth + role check applies.
 *
 * With { preview: true } it returns the email it would send and does nothing
 * else: no invoice number, PDF, email, status change or Tally job.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const piBlock = await rejectIfBookingPiStatement(id);
  if (piBlock) return piBlock;
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const isPreview = body.preview === true;
  const adminSupabase = await createAdminClient();

  // Auth: skip for internal webhook calls (skipAuth + secret header), else require session
  const isInternalCall = body.skipAuth === true && request.headers.get("x-internal-secret") === process.env.CRON_SECRET;
  let dbUserId: string | null = null;

  if (!isInternalCall) {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
    if (!dbUser || !["admin", "manager", "accounts"].includes(dbUser.role)) {
      return NextResponse.json({ error: "Only admin, manager, or accounts can generate GST invoices" }, { status: 403 });
    }
    dbUserId = dbUser.id;
  }

  const { data: statement, error: fetchErr } = await adminSupabase
    .from("billing_statements")
    .select(`
      *,
      contract:contracts!billing_statements_contract_id_fkey(
        id, contract_number, title, total_amount, subtotal, tax_percentage,
        start_date, end_date, next_billing_date, billing_cycle, location_id, items,
        lead:leads!contracts_lead_id_fkey(id, first_name, last_name, company, email, phone, state, gst_number, mobile, street, city, zip_code)
      ),
      usage_charges:usage_charges(id, description, quantity, unit_price, total, charge_date, booking_charge_kind, booking:bookings!usage_charges_booking_id_fkey(booking_number, check_in_at, check_out_at), contract_facility:contract_facilities!usage_charges_contract_facility_id_fkey(name))
    `)
    .eq("id", id)
    .single();

  if (fetchErr || !statement) {
    return NextResponse.json({ error: "Statement not found" }, { status: 404 });
  }

  if (statement.gst_invoice_number) {
    return NextResponse.json({ error: "GST invoice already generated", invoiceNumber: statement.gst_invoice_number }, { status: 409 });
  }
  if (statement.status === "draft") {
    return NextResponse.json({ error: "Statement must be finalized first" }, { status: 400 });
  }
  if (statement.status === "voided") {
    return NextResponse.json({ error: "Statement is voided" }, { status: 400 });
  }
  // On hold — something on this statement is being clarified/corrected.
  // Payment (if any) is already recorded by the time this endpoint runs — the
  // Razorpay webhook sets payment_status="paid" before firing this call — so
  // holding invoice issuance here never blocks payment recording. Responds
  // like the "standby" gate below rather than an error: the webhook's call is
  // fire-and-forget and only logs failures, and a manual click should read as
  // "deferred", not "broken".
  if (statement.held_at) {
    if (isPreview) {
      return NextResponse.json({ preview: { blocked: `This bill is on hold: ${statement.hold_reason}. Nothing will be made or sent until the hold is released.` } satisfies SendPreview });
    }
    return NextResponse.json({
      success: true,
      held: true,
      invoiceNumber: null,
      message: `GST invoice generation is on hold: ${statement.hold_reason}. Release the hold to issue it.`,
    });
  }
  // Payment must be fully received before a tax invoice can be issued.
  // (The Razorpay webhook always sets payment_status = "paid" before calling
  //  this endpoint, so the webhook path is unaffected by this check.)
  if (statement.payment_status !== "paid") {
    return NextResponse.json(
      { error: "GST invoice can only be generated after full payment is received. Record the payment first." },
      { status: 400 }
    );
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const contract = statement.contract as any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lead = contract?.lead as any;

  if (!contract) {
    return NextResponse.json({ error: "No contract linked to this statement" }, { status: 400 });
  }

  if (isPreview) {
    // Read-only versions of the two gates below: routeGstGenerationToTally()
    // queues a job, so a preview must never call it.
    if (await isTallyIssuanceActive(adminSupabase)) {
      return NextResponse.json({ preview: null, previewUnavailable: "Tally makes this invoice and it is emailed once Tally returns it, so there is no email to show yet" });
    }
    if (!(await isCrmGstEnabled(adminSupabase))) {
      return NextResponse.json({ preview: { blocked: "GST invoices are issued from the Tally Inbox at the moment, not from here. Nothing will be made or sent." } satisfies SendPreview });
    }
  }

  // ── Tally routing gate (surgical swap point #2: PI → GST after payment) ────
  // When Tally GST issuance is active, hand the invoice to Tally instead of
  // minting a CRM number + emailing here. The bridge mints the number and
  // dispatchTallyInvoice (ack path) sends the PDF. Returning here means the
  // webhook / manual trigger does NOT double-issue.
  if (!isPreview && await routeGstGenerationToTally(id)) {
    return NextResponse.json({
      success: true,
      routedToTally: true,
      invoiceNumber: null,   // assigned by Tally, mirrored back on ack
      totalAmount: 0,
      emailedTo: null,
      emailSkipped: true,    // delivery deferred to dispatchTallyInvoice
    });
  }

  // ── Standby gate: CRM GST off → payment recorded, invoice deferred ─────────
  if (!(await isCrmGstEnabled(adminSupabase))) {
    return NextResponse.json({
      success: true,
      standby: true,
      invoiceNumber: null,
      message: "GST invoice generation is on standby. Activate CRM GST or Tally Sync from Admin → Tally Sync.",
    });
  }

  // Generate sequential GST invoice number
  const fyStart = new Date().getMonth() >= 3 ? new Date().getFullYear() : new Date().getFullYear() - 1;
  const fyEnd = fyStart + 1;
  const fyPrefix = `TWV/INV/${String(fyStart).slice(-2)}-${String(fyEnd).slice(-2)}/`;

  const { count: existingCount } = await adminSupabase
    .from("billing_statements")
    .select("id", { count: "exact", head: true })
    .like("gst_invoice_number", `${fyPrefix}%`);

  const seqNum = (existingCount || 0) + 1;
  const invoiceNumber = `${fyPrefix}${String(seqNum).padStart(4, "0")}`;

  // Recalculate totals — derive from the structured line_items sections (the
  // same data the table below is built from) so the totals box can never
  // drift from what's printed. Falls back to the legacy per-field sum only
  // for statements predating the structured line_items JSONB.
  const usageCharges = (statement.usage_charges || []) as UsageChargeRow[];
  const usageAmount = usageCharges.reduce((s, c) => s + Number(c.total || 0), 0);
  const fixedAmount = Number(statement.fixed_amount || 0);
  const serviceUsageAmount = Number(statement.service_usage_amount || 0);
  const bookingUsageAmount = Number(statement.booking_usage_amount || 0);
  const structuredSections = (statement.line_items || []) as Array<{ type: string; label: string; items: Record<string, unknown>[]; subtotal: number }>;
  const subtotal = structuredSections.length > 0
    ? structuredSections.reduce((s, sec) => s + Number(sec.subtotal || 0), 0)
    : fixedAmount + usageAmount + serviceUsageAmount + bookingUsageAmount;
  const taxPercentage = Number(statement.tax_percentage || 18);

  // Place of supply is always Tamil Nadu — service rendered at TWV premises (always CGST+SGST)
  const isInterstate = false;
  const { cgst, sgst, igst, taxAmount, totalAmount } = computeGstAndRounding(subtotal, taxPercentage);

  const customerEmail = lead?.email;
  const customerName = lead ? `${lead.first_name || ""} ${lead.last_name || ""}`.trim() : "Customer";
  const periodLabel = new Date(statement.period_start + "T00:00:00").toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", month: "short", year: "numeric" });
  const { data: ccUsers } = await adminSupabase.from("users").select("email").in("role", ["admin", "accounts"]).eq("is_active", true);
  const ccEmails = (ccUsers || []).map((u) => u.email).filter(Boolean);

  if (isPreview) {
    // The number is only taken when the invoice is really made.
    const pending = "(number given when you send)";
    const preview: SendPreview = customerEmail
      ? {
          email: {
            to: customerEmail,
            cc: ccEmails,
            ...buildPaidGstInvoiceEmail({ customerName, periodLabel, invoiceNumber: pending, contractNumber: contract.contract_number, totalAmount }),
            attachments: ["GST invoice PDF, named after its number"],
          },
        }
      : {};
    return NextResponse.json({ preview });
  }

  // Fetch UPI ID for PDF
  let upiId: string | undefined;
  try {
    const { data: settings } = await adminSupabase.from("app_settings").select("key, value").eq("key", "upi_id");
    const settingsMap: Record<string, string> = {};
    (settings || []).forEach((s) => { settingsMap[s.key] = s.value; });
    upiId = settingsMap.upi_id;
  } catch { /* continue */ }

  // Build line items
  const lineItems: GstInvoiceData["lineItems"] = [];

  if (structuredSections.length > 0) {
    for (const section of structuredSections) {
      for (const item of section.items) {
        const desc = item.description || item.booking_number || section.label;
        let label = String(desc);
        if (section.type === "booking_usage" && item.date) {
          label = [String(item.date), item.space ? String(item.space) : "", item.time ? String(item.time) : "", item.duration ? String(item.duration) : ""].filter(Boolean).join(" · ");
        }
        lineItems.push({ description: withProrationBreakdown(label || section.label, item),
          workings: item.workings ? String(item.workings) : undefined, hsnSac: resolveHsnCode(section.type, String(item.hsn_sac_code || ""), section.label), qty: resolveLineItemQty(item, "gst-invoice"), rate: resolveLineItemRate(item), amount: Number(item.amount || 0) });
      }
    }
  } else {
    if (fixedAmount > 0) lineItems.push({ description: contract.title || `Workspace — ${contract.contract_number}`, hsnSac: resolveHsnCode("rent"), qty: 1, rate: fixedAmount, amount: fixedAmount });
    for (const charge of usageCharges) {
      const line = usageLine(toUsageLineInput(charge));
      lineItems.push({ description: line.description, workings: line.workings, hsnSac: resolveHsnCode("ad_hoc_charges", (charge as { hsn_sac_code?: string | null }).hsn_sac_code), qty: line.quantity, rate: line.unitPrice, amount: line.amount });
    }
  }

  // Customer-facing proof attached at bill-customer time — appended as extra
  // pages after the PDF is generated below (see mergeSupportingDocuments in
  // reimbursement-supporting-docs.ts). Mirrors dispatchGstDirect's handling
  // in send-proforma.ts, the other path that self-generates a GST invoice.
  const { docs: supportingDocs, strict: strictDocs } = await invoiceAttachments(adminSupabase, statement as unknown as { id: string; statement_type: string | null; case_id: string | null });

  // Generate GST invoice PDF
  const invoiceData: GstInvoiceData = {
    annexure: annexureFromSections(statement.line_items),
    invoiceNumber,
    invoiceDate: new Date().toISOString().slice(0, 10),
    isProforma: false,
    buyerName: lead?.company || `${lead?.first_name || ""} ${lead?.last_name || ""}`.trim() || "Customer",
    buyerAddress: [lead?.street, lead?.city, lead?.state, lead?.zip_code].filter(Boolean).join(", ") || undefined,
    buyerGstin: lead?.gst_number || undefined,
    buyerState: lead?.state || undefined,
    periodStart: statement.period_start,
    periodEnd: statement.period_end,
    contractNumber: contract.contract_number,
    poNumber: statement.po_number,
    lineItems,
    subtotal,
    cgst,
    sgst,
    igst,
    totalAmount,
    isInterstate,
    taxPercentage,
    upiId,
    supportingDocsCount: supportingDocs.length || undefined,
  };

  const doc = generateGstInvoicePDF(invoiceData);
  let pdfBuffer = Buffer.from(doc.output("arraybuffer"));
  if (supportingDocs.length > 0) {
    pdfBuffer = await mergeSupportingDocuments(adminSupabase, pdfBuffer, supportingDocs, { strict: strictDocs });
  }

  const storagePath = `invoices/${invoiceNumber.replace(/\//g, "-")}.pdf`;
  const { error: uploadErr } = await adminSupabase.storage
    .from("crm-documents")
    .upload(storagePath, pdfBuffer, { contentType: "application/pdf", upsert: true });

  if (uploadErr) console.error("[generate-gst-invoice] PDF upload failed:", uploadErr);

  // Email to customer
  const { subject: emailSubject, html: emailHtml } = buildPaidGstInvoiceEmail({
    customerName, periodLabel, invoiceNumber, contractNumber: contract.contract_number, totalAmount,
  });

  const now = new Date().toISOString();
  let emailedSuccessfully = false;
  let emailError: string | null = null;

  if (customerEmail) {
    try {
      const sent = await resend.emails.send({
        from: EMAIL_FROM,
        replyTo: EMAIL_REPLY_TO,
        to: [customerEmail],
        cc: ccEmails.length > 0 ? ccEmails : undefined,
        subject: emailSubject,
        html: emailHtml,
        attachments: !uploadErr ? [{ filename: `${invoiceNumber.replace(/\//g, "-")}.pdf`, content: pdfBuffer, contentType: "application/pdf" }] : undefined,
      });
      // The mailer reports a failed send in `error`; it does not throw.
      if (sent.error) throw new Error(sent.error.message);
      emailedSuccessfully = true;
    } catch (err) {
      console.error("[generate-gst-invoice] Email failed:", err);
      emailError = err instanceof Error ? err.message : "Email send failed";
    }
  }

  // Update statement — mark GST invoice generated + exported
  await adminSupabase
    .from("billing_statements")
    .update({
      gst_invoice_number: invoiceNumber,
      gst_invoice_path: uploadErr ? null : storagePath,
      emailed_at: emailedSuccessfully ? now : null,
      emailed_to: emailedSuccessfully ? customerEmail : null,
      status: "exported",
      exported_at: now,
      subtotal,
      tax_amount: taxAmount,
      total_amount: totalAmount,
      cgst_amount: cgst,
      sgst_amount: sgst,
      igst_amount: igst,
      is_interstate: isInterstate,
      buyer_gstin: lead?.gst_number || null,
      ...(dbUserId ? { gst_generated_by: dbUserId } : {}),
    })
    .eq("id", id);

  // next_billing_date is deliberately NOT touched here — see the same note in
  // the statement confirm route. The rent generator owns the anchor and derives
  // it from the period it billed; a cycle-blind +1 month here drifted quarterly
  // and half-yearly contracts onto the wrong cycle.

  if (dbUserId) {
    logAudit(adminSupabase, {
      entityType: "billing_statement",
      entityId: id,
      action: "update",
      performedBy: dbUserId,
      changes: {
        gst_invoice_number: { old: null, new: invoiceNumber },
        status: { old: statement.status, new: "exported" },
        emailed_to: { old: null, new: emailedSuccessfully ? customerEmail : null },
        ...(emailError ? { email_error: { old: null, new: emailError } } : {}),
      },
    });
  }

  const warnings = sendWarnings({ emailAttempted: !!customerEmail, emailError, linkError: null, linkMadeNow: false });
  if (uploadErr) {
    warnings.push(emailedSuccessfully
      ? "The invoice PDF could not be saved, so the email went without it."
      : "The invoice PDF could not be saved.");
  }

  return NextResponse.json({
    success: true,
    warnings,
    invoiceNumber,
    totalAmount,
    emailedTo: emailedSuccessfully ? customerEmail : null,
    emailSkipped: !customerEmail,
  });
}
