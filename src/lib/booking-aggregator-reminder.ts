/**
 * booking-aggregator-reminder.ts — SERVER-ONLY
 *
 * Follow-ups for booking aggregators: one email per aggregator listing every
 * unpaid proforma, with those proformas and the statement of account attached.
 * Uses the same ladder as invoices, continuing until paid. Never contacts an
 * attendee.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { AGGREGATOR_PI_CREATED_VIA, type BookingAggregator } from "@/lib/aggregator-booking";
import {
  aggregatorPdfInput, aggregatorSoaAttachment, bankDetailsHtml, loadAggregatorBooking,
} from "@/lib/booking-aggregator-server";
import { generateBookingPiPdf } from "@/lib/booking-pi-pdf";
import { insertReminderHistory } from "@/lib/payment-link-guard";
import {
  STAGES, SALES_CC_FROM_STAGE, daysOverdueFromDueDate, fetchCcPools, fmtDate, fmtINR, pickStageIndex,
} from "@/lib/payment-reminder";
import { shouldFire } from "@/lib/receivable-reminder";
import { resend, EMAIL_FROM, EMAIL_REPLY_TO } from "@/lib/mailer";
import { balanceDue, totalPaid } from "@/lib/settlement";

/** More than this many PDFs makes the email too heavy; the statement still lists everything. */
const MAX_ATTACHED_PROFORMAS = 10;

interface OpenRow {
  id: string;
  booking_id: string;
  booking_aggregator_id: string;
  total_amount: number;
  due_date: string;
  reminder_count: number | null;
  last_reminder_sent_at: string | null;
  booking: { booking_number: string; guest_name: string | null; aggregator_booking_id: string | null } | null;
  aggregator: BookingAggregator | null;
}

export interface AggregatorReminderResult {
  aggregator: string;
  count: number;
  amount: number;
  status: "sent" | "skip" | "error" | "would-send";
  reason?: string;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export async function sendAggregatorReminders(
  admin: SupabaseClient,
  opts: { onlyAggregatorId?: string; triggeredByUserId?: string | null; dry?: boolean; force?: boolean } = {},
): Promise<AggregatorReminderResult[]> {
  const manual = !!opts.onlyAggregatorId;
  let query = admin
    .from("billing_statements")
    .select(`
      id, booking_id, booking_aggregator_id, total_amount, due_date, reminder_count, last_reminder_sent_at,
      booking:bookings!billing_statements_booking_id_fkey(booking_number, guest_name, aggregator_booking_id),
      aggregator:booking_aggregators!billing_statements_booking_aggregator_id_fkey(*)
    `)
    .eq("created_via", AGGREGATOR_PI_CREATED_VIA)
    .in("payment_status", ["unpaid", "partially_paid"])
    .is("voided_at", null)
    // Only what the aggregator has actually received is chased.
    .not("emailed_at", "is", null);
  if (opts.onlyAggregatorId) query = query.eq("booking_aggregator_id", opts.onlyAggregatorId);
  const { data, error } = await query;
  if (error) {
    console.error("[booking-aggregator-reminder] load failed:", error.message);
    return [];
  }
  const rows = (data ?? []) as unknown as OpenRow[];
  if (rows.length === 0) return [];

  const { data: payments } = await admin
    .from("billing_payments")
    .select("billing_statement_id, amount, tds_amount")
    .in("billing_statement_id", rows.map((r) => r.id));
  const ccPools = await fetchCcPools(admin);

  const groups = new Map<string, OpenRow[]>();
  for (const r of rows) groups.set(r.booking_aggregator_id, [...(groups.get(r.booking_aggregator_id) ?? []), r]);

  const results: AggregatorReminderResult[] = [];
  for (const group of groups.values()) {
    const aggregator = group[0].aggregator;
    if (!aggregator) continue;
    const open = group
      .map((r) => ({
        ...r,
        balance: balanceDue(r.total_amount, totalPaid((payments ?? []).filter((p) => p.billing_statement_id === r.id))),
        days: daysOverdueFromDueDate(r.due_date),
      }))
      .filter((r) => r.balance > 0)
      .sort((a, b) => b.days - a.days);
    if (open.length === 0) continue;

    const amount = open.reduce((s, r) => s + r.balance, 0);
    const base = { aggregator: aggregator.name, count: open.length, amount };
    // Any one invoice falling due for its next step sends the whole list.
    const due = open.some((r) =>
      shouldFire("statement", pickStageIndex(r.days), r.reminder_count ?? 0, r.last_reminder_sent_at, opts.force).fire,
    );
    if (!manual && !due) {
      results.push({ ...base, status: "skip", reason: "nothing due for a reminder" });
      continue;
    }
    if (opts.dry) {
      results.push({ ...base, status: "would-send" });
      continue;
    }

    const stageIdx = Math.max(0, pickStageIndex(open[0].days));
    const stage = STAGES[stageIdx];
    const cc: string[] = [];
    if (stage.ccAccounts) cc.push(...ccPools.accounts);
    if (stage.ccManagerAndAdmin) cc.push(...ccPools.managerAndAdmin);
    if (stageIdx >= SALES_CC_FROM_STAGE) cc.push(...ccPools.salesAndCoordinator);

    try {
      const attachments = [await aggregatorSoaAttachment(admin, aggregator)];
      for (const r of open.slice(0, MAX_ATTACHED_PROFORMAS)) {
        const booking = await loadAggregatorBooking(admin, r.booking_id);
        if (!booking) continue;
        const input = aggregatorPdfInput(booking, Number(r.total_amount) - r.balance);
        input.aggregator!.due_date = r.due_date;
        const doc = await generateBookingPiPdf(input);
        attachments.push({ filename: `${input.pi_number}.pdf`, content: Buffer.from(doc.output("arraybuffer")), contentType: "application/pdf" });
      }

      const lines = open.map((r) =>
        `<tr><td style="padding:4px 8px 4px 0">${escapeHtml(r.booking?.booking_number ?? "")}</td><td style="padding:4px 8px">${escapeHtml(r.booking?.guest_name ?? "")}</td><td style="padding:4px 8px">${escapeHtml(r.booking?.aggregator_booking_id ?? "")}</td><td style="padding:4px 8px">${fmtDate(r.due_date)}</td><td style="padding:4px 0;text-align:right">Rs. ${fmtINR(r.balance)}</td></tr>`,
      ).join("");
      const { error: sendError } = await resend.emails.send({
        from: EMAIL_FROM,
        replyTo: EMAIL_REPLY_TO,
        to: [aggregator.billing_email],
        cc: cc.length > 0 ? [...new Set(cc.filter(Boolean))] : undefined,
        subject: `${stage.toneLabel}: Rs. ${fmtINR(amount)} pending on ${open.length} booking${open.length > 1 ? "s" : ""} - The WorkVilla`,
        attachments,
        html: `<div style="font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px">
          <p>Dear ${escapeHtml(aggregator.company_name)},</p>
          <p>Payment is pending for the bookings below. Your statement of account${attachments.length > 1 ? " and the proforma invoices are" : " is"} attached.</p>
          <table style="border-collapse:collapse;font-size:13px">
            <tr style="color:#666;text-align:left"><th>Booking</th><th style="padding:4px 8px">Attendee</th><th style="padding:4px 8px">Your ID</th><th style="padding:4px 8px">Due</th><th style="text-align:right">Balance</th></tr>
            ${lines}
          </table>
          <p><b>Total pending: Rs. ${fmtINR(amount)}</b></p>
          ${bankDetailsHtml()}
          <p style="font-size:12px;color:#666">If you have already paid, please ignore this reminder.</p>
          <p>The WorkVilla</p></div>`,
      });

      const sentAt = new Date().toISOString();
      await insertReminderHistory(admin, "receivable_reminder_sends", open.map((r) => ({
        kind: "booking_aggregator", receivable_id: r.id, stage_index: stageIdx, stage_label: stage.toneLabel,
        channel: "email", recipient: aggregator.billing_email,
        status: sendError ? "failed" : "sent", error: sendError?.message ?? null,
        triggered_by: manual ? "manual" : "cron", triggered_by_user_id: opts.triggeredByUserId ?? null,
      })));
      if (sendError) {
        results.push({ ...base, status: "error", reason: sendError.message });
        continue;
      }
      // Each invoice records the step it has itself reached, not the oldest one's.
      await Promise.all(open.map((r) =>
        admin
          .from("billing_statements")
          .update({
            reminder_count: Math.max(r.reminder_count ?? 0, pickStageIndex(r.days) + 1),
            last_reminder_sent_at: sentAt,
          })
          .eq("id", r.id),
      ));
      results.push({ ...base, status: "sent" });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.error(`[booking-aggregator-reminder] ${aggregator.name}:`, reason);
      results.push({ ...base, status: "error", reason });
    }
  }
  return results;
}
