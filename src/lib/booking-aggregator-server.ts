/**
 * booking-aggregator-server.ts — SERVER-ONLY
 *
 * The proforma behind an aggregator booking: a billing statement that carries
 * only the room charge, is owed by the booking aggregator, and lists in
 * Receivables. Money received against it is recorded on the booking with
 * payer = 'aggregator', so it never mixes with what the attendee pays on site.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AGGREGATOR_PI_CREATED_VIA, EXTRAS_SETTLED_ALLOWANCE, aggregatorPiDueDate, attendeeExtrasDue, paidByPayer, payerShares, shareSettled,
  type BookingAggregator, type ExtraDues,
} from "@/lib/aggregator-booking";
import { buildBookingPi, bookingPiNumber, type BookingPiTotals } from "@/lib/booking-pi";
import { generateBookingPiPdf, type BookingPiPdfInput } from "@/lib/booking-pi-pdf";
import { bookingModeForStatementPayment, bookingPaymentMarker, paymentsToMirror, todayIstYmd } from "@/lib/booking-pi-statement";
import { bookingPaymentTolerance } from "@/lib/booking-payment-rules";
import { maybeCreateBookingGstTask } from "@/lib/booking-gst-task";
import { logAudit } from "@/lib/audit";
import { resolveHsnCode } from "@/lib/e-invoice/sac-codes";
import { resend, EMAIL_FROM, EMAIL_REPLY_TO } from "@/lib/mailer";
import { buildStatementOfAccountPdf, loadSoaPayments, mapStatements, STATEMENT_COLUMNS, type SoaResult } from "@/lib/statement-of-account-server";
import { buildLedger, currentFyStartYear, soaRange } from "@/lib/statement-of-account";
import { COMPANY_BANK_DETAILS } from "@/lib/constants";
import { formatCurrency, formatDate } from "@/lib/utils";

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const BOOKING_SELECT =
  `id, booking_number, status, payment_status, booking_date, start_time, end_time, duration_hours,
   total_amount, gst_rate, gst_amount, total_amount_with_gst, guest_name, guest_phone,
   aggregator_booking_id, booking_aggregator_id, pi_number,
   space:spaces!bookings_space_id_fkey(name), location:locations!bookings_location_id_fkey(name),
   aggregator:booking_aggregators!bookings_booking_aggregator_id_fkey(*),
   addons:booking_addons(total_with_gst)`;

export interface AggregatorBookingRow {
  id: string;
  booking_number: string | null;
  status: string;
  payment_status: string;
  booking_date: string;
  start_time: string;
  end_time: string;
  duration_hours: number | null;
  total_amount: number;
  gst_rate: number | null;
  gst_amount: number | null;
  total_amount_with_gst: number | null;
  guest_name: string | null;
  guest_phone: string | null;
  aggregator_booking_id: string | null;
  booking_aggregator_id: string | null;
  pi_number: string | null;
  space: { name: string } | null;
  location: { name: string } | null;
  aggregator: BookingAggregator | null;
  addons: { total_with_gst: number }[] | null;
}

export async function loadAggregatorBooking(admin: SupabaseClient, bookingId: string): Promise<AggregatorBookingRow | null> {
  const { data, error } = await admin.from("bookings").select(BOOKING_SELECT).eq("id", bookingId).maybeSingle();
  if (error) {
    console.error(`[booking-aggregator] load failed for booking ${bookingId}:`, error.message);
    return null;
  }
  const row = data as unknown as AggregatorBookingRow | null;
  return row?.booking_aggregator_id ? row : null;
}

/** The aggregator's figures: the room only, never the extras. */
function aggregatorTotals(b: AggregatorBookingRow): BookingPiTotals {
  const share = payerShares(b, b.addons ?? []).aggregator;
  return buildBookingPi({
    booking_number: b.booking_number,
    space_name: b.space?.name || "Meeting room",
    duration_hours: b.duration_hours,
    total_amount: b.total_amount,
    gst_rate: b.gst_rate,
    gst_amount: b.gst_amount,
    total_amount_with_gst: share,
    addons: [],
  });
}

export function aggregatorPdfInput(b: AggregatorBookingRow, paidSoFar: number): BookingPiPdfInput {
  const a = b.aggregator!;
  return {
    pi_number: b.pi_number || bookingPiNumber(b.booking_number, b.id),
    booking_number: b.booking_number,
    customer_name: a.company_name,
    company: null,
    location_name: b.location?.name || "",
    space_name: b.space?.name || "Meeting room",
    booking_date: b.booking_date,
    start_time: b.start_time,
    end_time: b.end_time,
    totals: aggregatorTotals(b),
    paid_so_far: paidSoFar,
    payment_link_url: null,
    aggregator: {
      address: [a.billing_address, a.billing_state].filter(Boolean).join(", "),
      gstin: a.gst_number,
      due_date: aggregatorPiDueDate(a.payment_due_days),
      attendee_name: b.guest_name || "",
      attendee_phone: b.guest_phone || "",
      booking_ref: b.aggregator_booking_id || "",
    },
  };
}

interface LiveStatement {
  id: string;
  total_amount: number;
  payment_status: string;
  due_date: string | null;
  emailed_at: string | null;
}

export async function findAggregatorStatement(admin: SupabaseClient, bookingId: string): Promise<LiveStatement | null> {
  const { data } = await admin
    .from("billing_statements")
    .select("id, total_amount, payment_status, due_date, emailed_at")
    .eq("booking_id", bookingId)
    .eq("created_via", AGGREGATOR_PI_CREATED_VIA)
    .is("voided_at", null)
    .maybeSingle();
  return data as LiveStatement | null;
}

/**
 * Keep the aggregator's statement in step with its booking: void it if the
 * booking was cancelled before any money arrived, copy over the aggregator's
 * verified payments, and recompute its status. Extras and the attendee's
 * payments are ignored throughout. Does nothing without a statement.
 */
export async function syncAggregatorStatement(admin: SupabaseClient, bookingId: string): Promise<void> {
  const statement = await findAggregatorStatement(admin, bookingId);
  if (!statement) return;
  const booking = await loadAggregatorBooking(admin, bookingId);
  if (!booking) return;

  const [{ data: payments }, { data: mirrored }] = await Promise.all([
    admin
      .from("booking_payments")
      .select("id, amount, tds_amount, payer, status, payment_mode, payment_reference, razorpay_payment_id, created_at")
      .eq("booking_id", bookingId),
    admin
      .from("billing_payments")
      .select("id, payment_reference, razorpay_payment_id")
      .eq("billing_statement_id", statement.id),
  ]);
  const own = (payments ?? []).filter((p) => p.payer === "aggregator" && p.status === "verified");

  const voidable = ["cancelled", "no_show"].includes(booking.status) || booking.payment_status === "waived";
  if (voidable && own.length === 0) {
    await admin
      .from("billing_statements")
      .update({ status: "voided", voided_at: new Date().toISOString(), void_reason: "Booking no longer billed to the aggregator" })
      .eq("id", statement.id)
      .is("voided_at", null);
    return;
  }

  for (const p of paymentsToMirror(own, mirrored ?? [])) {
    const tds = Number((p as unknown as { tds_amount: number }).tds_amount) || 0;
    const { error } = await admin.from("billing_payments").insert({
      billing_statement_id: statement.id,
      amount: Math.round((Number(p.amount) - tds) * 100) / 100,
      tds_amount: tds,
      payment_date: todayIstYmd(new Date(p.created_at)),
      payment_mode: p.payment_mode,
      payment_reference: bookingPaymentMarker(p.id),
      notes: p.payment_reference ? `Ref ${p.payment_reference}` : "Recorded on the booking",
    });
    if (error && error.code !== "23505") {
      console.error(`[booking-aggregator] mirror failed for booking ${bookingId}:`, error.message);
    }
  }

  const totals = aggregatorTotals(booking);
  const paid = paidByPayer(own, "aggregator");
  const status = shareSettled(totals.total, paid, "aggregator") ? "paid" : paid > 0 ? "partially_paid" : "unpaid";
  await admin
    .from("billing_statements")
    .update({ payment_status: status, total_amount: totals.total })
    .eq("id", statement.id);
}

/**
 * What the attendee still owes on an aggregator booking, or null when the
 * booking is not an aggregator's. Payment links and counter collections use
 * this, so an attendee is never asked for the room.
 */
export async function attendeeBalance(admin: SupabaseClient, bookingId: string): Promise<number | null> {
  const booking = await loadAggregatorBooking(admin, bookingId);
  if (!booking) return null;
  const { data } = await admin
    .from("booking_payments")
    .select("amount, status, payment_mode, payer")
    .eq("booking_id", bookingId);
  const extra = await loadExtraDues(admin, bookingId);
  return attendeeExtrasDue(booking, booking.addons ?? [], data ?? [], Number(extra?.waived_amount) || 0);
}

/** Null when there is nothing recorded, or the table is not there yet. */
export async function loadExtraDues(client: SupabaseClient, bookingId: string): Promise<ExtraDues | null> {
  const { data } = await client.from("booking_extra_dues").select("*").eq("booking_id", bookingId).maybeSingle();
  return (data as ExtraDues | null) ?? null;
}

/** Mark the booking paid once everything not waived off has come in. */
export async function markPaidIfSettled(admin: SupabaseClient, bookingId: string, mode?: string): Promise<void> {
  const [{ data: booking }, { data: verified }, extra] = await Promise.all([
    admin.from("bookings").select("total_amount, total_amount_with_gst, payment_status").eq("id", bookingId).single(),
    admin.from("booking_payments").select("amount").eq("booking_id", bookingId).eq("status", "verified"),
    loadExtraDues(admin, bookingId),
  ]);
  if (!booking || booking.payment_status === "waived") return;
  const total = (Number(booking.total_amount_with_gst || booking.total_amount) || 0) - (Number(extra?.waived_amount) || 0);
  const received = (verified ?? []).reduce((s, p) => s + Number(p.amount), 0);
  if (total > 0 && received >= total - bookingPaymentTolerance(total)) {
    await admin.from("bookings").update({ payment_status: "paid", ...(mode ? { payment_mode: mode } : {}) }).eq("id", bookingId);
  }
}

/**
 * Extras still to be collected before an aggregator booking is checked out.
 * Zero for every other booking, and for a complimentary one.
 */
export async function unpaidExtrasAtCheckout(admin: SupabaseClient, bookingId: string): Promise<number> {
  const booking = await loadAggregatorBooking(admin, bookingId);
  if (!booking || booking.payment_status === "waived") return 0;
  const due = (await attendeeBalance(admin, bookingId)) ?? 0;
  return due > EXTRAS_SETTLED_ALLOWANCE ? due : 0;
}

/** Statements of one aggregator as a financial-year ledger. */
export async function loadAggregatorSoa(
  admin: SupabaseClient,
  aggregator: BookingAggregator,
  fyStartYear: number = currentFyStartYear(),
): Promise<SoaResult> {
  const { data, error } = await admin
    .from("billing_statements")
    .select(STATEMENT_COLUMNS)
    .eq("booking_aggregator_id", aggregator.id)
    .not("status", "in", "(draft,voided,discarded)")
    .is("voided_at", null);
  if (error) throw new Error(error.message);

  const ids = (data ?? []).map((s) => (s as unknown as { id: string }).id);
  const { data: refs } = ids.length
    ? await admin
        .from("billing_statements")
        .select("id, booking:bookings!billing_statements_booking_id_fkey(booking_number, guest_name, aggregator_booking_id)")
        .in("id", ids)
    : { data: [] };
  const byId = new Map(
    (refs ?? []).map((r) => {
      const b = (r as unknown as { booking: { booking_number: string; guest_name: string | null; aggregator_booking_id: string | null } | null }).booking;
      return [r.id as string, b ? [b.booking_number, b.guest_name, b.aggregator_booking_id].filter(Boolean).join(" · ") : null];
    }),
  );

  const statements = mapStatements(data).map((s) => ({ ...s, reference: byId.get(s.id) ?? s.reference }));
  const payments = await loadSoaPayments(admin, ids);
  return {
    ledger: buildLedger(statements, payments, soaRange(fyStartYear)),
    party: {
      name: aggregator.company_name,
      address: [aggregator.billing_address, aggregator.billing_state].filter(Boolean).join(", "),
      gstin: aggregator.gst_number,
    },
    referenceLabel: "Booking · Attendee · Your ID",
  };
}

export async function aggregatorSoaAttachment(admin: SupabaseClient, aggregator: BookingAggregator, fy?: number) {
  const soa = await loadAggregatorSoa(admin, aggregator, fy);
  return {
    filename: `Statement-of-account-${aggregator.name.replace(/[^\w-]+/g, "-")}.pdf`,
    content: buildStatementOfAccountPdf(soa),
    contentType: "application/pdf",
  };
}

export const bankDetailsHtml = () =>
  `<p>Pay by bank transfer:<br>${escapeHtml(COMPANY_BANK_DETAILS.accountName)}<br>A/C ${escapeHtml(COMPANY_BANK_DETAILS.accountNumber)} · IFSC ${escapeHtml(COMPANY_BANK_DETAILS.ifscCode)}<br>${escapeHtml(COMPANY_BANK_DETAILS.bank)}, ${escapeHtml(COMPANY_BANK_DETAILS.branch)}</p>`;

export type SendResult = { ok: true; statementId: string; sentTo: string } | { ok: false; status: number; error: string };

/**
 * Email the aggregator its proforma and list it in Receivables. The statement is
 * created first so a failed email leaves it unsent (and visible as such), never
 * an email with nothing behind it.
 */
export async function sendAggregatorProforma(
  admin: SupabaseClient,
  bookingId: string,
  sender: { id: string },
): Promise<SendResult> {
  const booking = await loadAggregatorBooking(admin, bookingId);
  if (!booking?.aggregator) return { ok: false, status: 404, error: "This is not an aggregator booking." };
  if (booking.status !== "checked_out") {
    return { ok: false, status: 400, error: "The proforma is sent after checkout." };
  }
  if (booking.payment_status === "waived") {
    return { ok: false, status: 400, error: "This booking is complimentary, so there is nothing to bill." };
  }
  const totals = aggregatorTotals(booking);
  if (totals.total <= 0) return { ok: false, status: 400, error: "There is no room charge to bill." };

  const aggregator = booking.aggregator;
  let statement = await findAggregatorStatement(admin, bookingId);
  const input = aggregatorPdfInput(booking, 0);
  if (statement?.due_date) input.aggregator!.due_date = statement.due_date;

  if (!statement) {
    const today = todayIstYmd();
    const hsn = resolveHsnCode("booking_usage");
    const { data, error } = await admin
      .from("billing_statements")
      .insert({
        booking_id: bookingId,
        booking_aggregator_id: aggregator.id,
        statement_type: "usage",
        created_via: AGGREGATOR_PI_CREATED_VIA,
        status: "finalized",
        payment_status: "unpaid",
        handoff_state: "pi_awaiting_payment",
        period_start: booking.booking_date,
        period_end: booking.booking_date,
        subtotal: totals.subtotal,
        fixed_amount: totals.subtotal,
        tax_percentage: Number(booking.gst_rate) || 0,
        tax_amount: totals.gst,
        total_amount: totals.total,
        due_date: input.aggregator!.due_date,
        finalized_at: new Date().toISOString(),
        line_items: [{
          type: "usage",
          label: `Booking ${input.pi_number} · ${booking.guest_name ?? ""} · ${today}`,
          items: totals.lines.map((l) => ({ description: l.description, qty: l.quantity, unit_price: l.rate, amount: l.amount, hsn_sac_code: hsn })),
          subtotal: totals.subtotal,
        }],
      })
      .select("id, total_amount, payment_status, due_date, emailed_at")
      .single();
    if (error) {
      console.error(`[booking-aggregator] statement insert failed for ${bookingId}:`, error.message);
      return { ok: false, status: 500, error: "The proforma could not be created. Try again." };
    }
    statement = data as LiveStatement;
  }

  const doc = await generateBookingPiPdf(input);
  const { error: sendError } = await resend.emails.send({
    from: EMAIL_FROM,
    replyTo: EMAIL_REPLY_TO,
    to: aggregator.billing_email,
    subject: `Proforma invoice ${input.pi_number} - booking ${booking.aggregator_booking_id ?? booking.booking_number} - The WorkVilla`,
    patient: true,
    html: `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <p>Dear ${escapeHtml(aggregator.company_name)},</p>
      <p>The proforma invoice for your booking on ${formatDate(booking.booking_date + "T00:00:00")} is attached.</p>
      <p>Attendee: <b>${escapeHtml(booking.guest_name ?? "")}</b>, ${escapeHtml(booking.guest_phone ?? "")}<br>Your booking ID: <b>${escapeHtml(booking.aggregator_booking_id ?? "")}</b></p>
      <p><b>${formatCurrency(totals.total)}</b> is due by ${formatDate(input.aggregator!.due_date + "T00:00:00")}.</p>
      ${bankDetailsHtml()}
      <p>This is not a tax invoice. The GST invoice follows full payment.</p>
      <p>The WorkVilla</p></div>`,
    attachments: [{ filename: `${input.pi_number}.pdf`, content: Buffer.from(doc.output("arraybuffer")), contentType: "application/pdf" }],
  });
  if (sendError) return { ok: false, status: 502, error: "The email could not be sent. Try again from the booking." };

  const sentAt = new Date().toISOString();
  await Promise.all([
    admin.from("billing_statements").update({ emailed_at: sentAt, proforma_sent_at: sentAt }).eq("id", statement.id),
    admin.from("bookings").update({ pi_number: input.pi_number, pi_sent_at: sentAt, pi_sent_by: sender.id, pi_sent_to: aggregator.billing_email }).eq("id", bookingId),
  ]);
  await syncAggregatorStatement(admin, bookingId);
  return { ok: true, statementId: statement.id, sentTo: aggregator.billing_email };
}

export async function sendAggregatorBookingConfirmation(a: {
  to: string; aggregatorName: string; attendeeName: string; bookingRef: string; spaceName: string;
  bookingDate: string; startTime: string; endTime: string; amount: number;
}): Promise<void> {
  try {
    const { error } = await resend.emails.send({
      from: EMAIL_FROM,
      replyTo: EMAIL_REPLY_TO,
      to: a.to,
      subject: `Room booked in your name: ${a.bookingRef}`,
      patient: true,
      html: `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
        <p>Dear ${escapeHtml(a.aggregatorName)},</p>
        <p>${escapeHtml(a.spaceName)}, ${formatDate(a.bookingDate + "T00:00:00")}, ${a.startTime.slice(0, 5)} to ${a.endTime.slice(0, 5)}, for <b>${escapeHtml(a.attendeeName)}</b>. Your booking ID: <b>${escapeHtml(a.bookingRef)}</b>.</p>
        <p>${formatCurrency(a.amount)} will be billed to you after the event.</p>
        <p><b>If you did not make this booking, reply to this email.</b></p>
        <p>The WorkVilla</p></div>`,
    });
    if (error) console.error("[booking-aggregator] confirmation email failed:", error.message);
  } catch (err) {
    console.error("[booking-aggregator] confirmation email failed:", err instanceof Error ? err.message : err);
  }
}

export async function emailAggregatorStatement(admin: SupabaseClient, aggregator: BookingAggregator, fy?: number): Promise<boolean> {
  const { error } = await resend.emails.send({
    from: EMAIL_FROM,
    replyTo: EMAIL_REPLY_TO,
    to: aggregator.billing_email,
    subject: "Statement of account - The WorkVilla",
    patient: true,
    html: `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <p>Dear ${escapeHtml(aggregator.company_name)},</p>
      <p>Your statement of account is attached.</p>${bankDetailsHtml()}<p>The WorkVilla</p></div>`,
    attachments: [await aggregatorSoaAttachment(admin, aggregator, fy)],
  });
  if (error) console.error("[booking-aggregator] statement email failed:", error.message);
  return !error;
}

/**
 * Accounts record an aggregator's payment from Receivables. The invoice is
 * credited with the cash plus any TDS the aggregator deducted.
 */
export async function recordAggregatorPayment(
  admin: SupabaseClient,
  a: { bookingId: string; cash: number; tds: number; mode: string; reference: string | null; notes: string | null; actorId: string },
): Promise<{ ok: true; paymentId: string } | { ok: false; error: string }> {
  const mode = bookingModeForStatementPayment(a.mode);
  const { data, error } = await admin.rpc("insert_aggregator_booking_payment", {
    p_booking_id: a.bookingId,
    p_amount: Math.round((a.cash + a.tds) * 100) / 100,
    p_tds_amount: a.tds,
    p_payment_mode: mode,
    p_payment_reference: a.reference,
    p_created_by: a.actorId,
    p_verification_notes: a.notes,
  });
  if (error) return { ok: false, error: error.message };
  const result = data as { error?: string; payment?: { id: string } };
  if (result.error || !result.payment) return { ok: false, error: result.error ?? "The payment could not be recorded" };

  // The booking reads as paid only once the attendee's extras are in too.
  await markPaidIfSettled(admin, a.bookingId, mode);
  await syncAggregatorStatement(admin, a.bookingId);
  await maybeCreateBookingGstTask(admin, a.bookingId);
  void logAudit(admin, {
    entityType: "booking_payment",
    entityId: result.payment.id,
    action: "create",
    performedBy: a.actorId,
    changes: { payer: { old: null, new: "aggregator" }, amount: { old: null, new: a.cash }, tds_amount: { old: null, new: a.tds } },
  });
  return { ok: true, paymentId: result.payment.id };
}
