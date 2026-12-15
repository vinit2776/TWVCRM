import { NextRequest, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/server";
import { pingCronHealth } from "@/lib/cron-ping";
import {
  STAGES, pickStageIndex, daysOverdueFromDueDate,
  sendConsolidatedReminder, fetchCcPools, hasReachedCustomer, byLeastRecentlyReminded,
  type CcPools,
} from "@/lib/payment-reminder";
import {
  groupForConsolidatedReminder, reminderLeadKey, type ReminderCandidate,
} from "@/lib/reminder-consolidation";
import {
  pickStageForKind, shouldFire, sendReceivableReminder,
} from "@/lib/receivable-reminder";
import { readVoRemindersMode } from "@/lib/vo-reminder-send";
import { ownedByVoReminder } from "@/lib/vo-adhoc-statements";
import { fetchDunnableReceivables } from "@/lib/receivable-fetch";
import { isBookingProforma } from "@/lib/aggregator-booking";
import { sendAggregatorReminders } from "@/lib/booking-aggregator-reminder";

// This used to be 60s. Sends are sequential (~2s each: email + WhatsApp), so the run was
// killed ~25 sends in, every day, before the health ping — and the rest of the due
// reminders (plus the whole deposits/top-ups pass) were never reached.
export const maxDuration = 300;

// Catch-up throttle. A backlog is released over a few days instead of in one burst to
// customers, and a run can never be cut off mid-flight: past STOP_STARTING_AFTER_MS no
// new send begins, so the health ping always lands. Anything left over is reported as
// `deferred` and picked up next run — oldest / never-reminded first, so nobody starves.
const MAX_STATEMENT_SENDS_PER_RUN = 30;
const MAX_OTHER_SENDS_PER_RUN = 15;
const STOP_STARTING_AFTER_MS = 240_000;

/**
 * GET /api/cron/payment-reminder
 *
 * Daily customer payment-reminder cron. See src/lib/payment-reminder.ts for
 * the ladder definition + send logic (shared with the manual "Send Reminder
 * Now" button on /accounting/receivables).
 *
 * One email per customer: invoices that are due for the same customer are sent
 * together (total as the amount due, a per-invoice breakdown, PDFs attached) —
 * see sendConsolidatedReminder. A group sends when any one of its invoices is
 * due for a reminder; the stage, CC and tone follow its most overdue invoice.
 *
 * Idempotency: reminder_count gates per-stage; only fires when stageIdx >=
 * reminder_count, EXCEPT the terminal stage (stage 5, "Continued follow-up")
 * which is marked perpetualEveryDays and re-fires on its own cadence (every 3
 * days) until the statement is paid or voided. Manual collections runs in
 * parallel — this is the steady automated drumbeat.
 *
 * Throttle: non-perpetual stages have a 48h floor between sends. Perpetual
 * re-fires gate by the stage's own cadence (e.g. 3 days).
 *
 * Query: ?dry=1   — preview only, send nothing
 *        ?force=1 — bypass 48h throttle (testing)
 */
export async function GET(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const url = new URL(request.url);
  const dry = url.searchParams.get("dry") === "1";
  const force = url.searchParams.get("force") === "1";

  const startedAt = Date.now();
  const admin = createAdminClient();
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "https://twv-crm.vercel.app").trim();

  // Pull every unpaid finalized statement with a due_date.
  const { data: statements, error } = await admin
    .from("billing_statements")
    .select(`
      id, statement_number, period_start, period_end, due_date, total_amount,
      payment_status, razorpay_payment_link_id, razorpay_payment_link_url,
      reminder_count, last_reminder_sent_at, voided_at,
      issuance_channel, tally_delivered_at, proforma_sent_at, emailed_at,
      gst_invoice_number, gst_invoice_path, pi_cancelled_at, created_via, case_id, statement_type,
      contract:contracts!billing_statements_contract_id_fkey(
        id, contract_number,
        lead:leads!contracts_lead_id_fkey(id, first_name, last_name, company, email, phone, mobile)
      ),
      proposal:proposals!billing_statements_proposal_id_fkey(
        id, proposal_number,
        lead:leads!proposals_lead_id_fkey(id, first_name, last_name, company, email, phone, mobile)
      ),
      invoice:proforma_invoices!billing_statements_invoice_id_fkey(
        id, invoice_number,
        lead:leads!proforma_invoices_lead_id_fkey(id, first_name, last_name, company, email, phone, mobile)
      )
    `)
    .in("status", ["finalized", "exported"])
    .in("payment_status", ["unpaid", "partially_paid"])
    .is("voided_at", null)
    // A GST invoice awaiting its credit note is being withdrawn — never dun it.
    .is("cancellation_requested_at", null)
    .not("due_date", "is", null);

  if (error) {
    await pingCronHealth("cron/payment-reminder", "error", { error: error.message });
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const ccPools = await fetchCcPools(admin);
  let sent = 0, skipped = 0, errors = 0, deferred = 0;
  // Reminders that went out without a Pay button because no working link could be secured.
  const linkIssues: string[] = [];
  // Statements held back because there's no evidence the customer ever received
  // them. Reported, never silent — each one needs a human to resend it.
  const undelivered: string[] = [];
  const summary: { id: string; stmt: string; stage: number; tone: string; channel: string; status: string; reason?: string }[] = [];

  // While VO reminders are live a case's ad-hoc invoice is chased in the party's
  // combined email, not here. A failed mode read counts as off: nothing is dropped.
  const voMode = await readVoRemindersMode(admin).catch(() => "off" as const);
  const ordered = [...(statements || [])].sort(byLeastRecentlyReminded);

  // Pass 1 — decide, per statement, whether it is chaseable and whether its own
  // ladder says "send now". Nothing is sent here. Statements already due go on
  // as candidates; they are then grouped per customer so someone with several
  // overdue invoices gets ONE email listing all of them, not one per invoice.
  const candidates: ReminderCandidate<(typeof ordered)[number]>[] = [];
  for (const s of ordered) {
    // A booking's PI is chased in the second pass (it has no contract, proposal or
    // invoice to find the customer through), so it is not counted as skipped here.
    if (isBookingProforma(s.created_via)) continue;
    if (ownedByVoReminder({ statement_type: s.statement_type as string | null, created_via: s.created_via as string | null, case_id: s.case_id as string | null }, voMode)) continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const contract: any = s.contract;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const proposal: any = s.proposal;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const invoice: any = s.invoice;
    if (!contract && !proposal && !invoice) { skipped++; summary.push({ id: s.id, stmt: s.statement_number, stage: -1, tone: "—", channel: "—", status: "skip", reason: "no contract, proposal, or invoice" }); continue; }
    const lead = contract?.lead ?? proposal?.lead ?? invoice?.lead;
    if (!lead?.email && !(lead?.mobile || lead?.phone)) {
      skipped++; summary.push({ id: s.id, stmt: s.statement_number, stage: -1, tone: "—", channel: "—", status: "skip", reason: "no contact" });
      continue;
    }

    // Never dun an invoice the customer hasn't actually received.
    //
    // This used to guard Tally-issued statements only, on the assumption that
    // a CRM-issued one "was delivered at the moment due_date was stamped".
    // That assumption is false: a statement is finalized and due-dated BEFORE
    // dispatch, so any failed send leaves a perfectly normal-looking receivable
    // that nobody has ever seen. The ladder would then chase the customer —
    // escalating tone and all — for an invoice that never left the building.
    //
    // hasReachedCustomer() checks the per-path delivery stamps instead. A
    // statement with none of them is NOT dropped quietly: it is counted and
    // named in the response so accounts can resend it (or dun it by hand from
    // /accounting/receivables, which stays available for exactly this case).
    // Being excluded here also keeps it out of a consolidated email's table.
    if (!hasReachedCustomer(s)) {
      skipped++; undelivered.push(s.statement_number as string);
      summary.push({ id: s.id, stmt: s.statement_number, stage: -1, tone: "—", channel: "—", status: "skip", reason: "never delivered to customer — needs a resend" });
      continue;
    }

    const daysOverdue = daysOverdueFromDueDate(s.due_date as string);
    const stageIdx = pickStageIndex(daysOverdue);
    if (stageIdx < 0) { skipped++; summary.push({ id: s.id, stmt: s.statement_number, stage: -1, tone: "pre-due", channel: "—", status: "skip", reason: "not yet due" }); continue; }

    // Stage gating with perpetual re-fire support:
    //   • Stage hasn't fired yet (stageIdx >= reminder_count) → send.
    //   • Stage has fired AND is the terminal one AND has perpetualEveryDays
    //     set → re-fire once enough time has passed.
    //   • Otherwise skip (moved past this stage, or stage isn't perpetual).
    const stage = STAGES[stageIdx];
    const remCount = s.reminder_count || 0;
    const isFirstFire = stageIdx >= remCount;
    const isPerpetualRefire =
      !isFirstFire && stage.perpetualEveryDays !== undefined && stageIdx === STAGES.length - 1;
    let gatePass = true;
    let reason = "";
    if (!isFirstFire && !isPerpetualRefire) {
      gatePass = false; reason = "stage already sent";
    } else if (!force && s.last_reminder_sent_at) {
      // Throttle:
      //   • Perpetual re-fires: gate by the stage's own cadence (e.g. 3 days).
      //   • All other sends: 48h base throttle to prevent accidental double-fires.
      const elapsedMs = Date.now() - Date.parse(s.last_reminder_sent_at as string);
      const minIntervalMs = isPerpetualRefire
        ? (stage.perpetualEveryDays as number) * 24 * 60 * 60 * 1000
        : 48 * 60 * 60 * 1000;
      if (elapsedMs < minIntervalMs) {
        gatePass = false;
        reason = isPerpetualRefire
          ? `<${stage.perpetualEveryDays}d since last (perpetual cadence)`
          : "<48h since last";
      }
    }
    if (!gatePass) summary.push({ id: s.id, stmt: s.statement_number, stage: stageIdx, tone: stage.toneLabel, channel: "—", status: "skip", reason });
    candidates.push({ statement: s, leadKey: reminderLeadKey(lead, s.id as string), daysOverdue, gatePass });
  }

  // Pass 2 — one send per customer. A group sends when ANY of its invoices is
  // due for a reminder; every due invoice then rides along in that email.
  const { send: groups, held } = groupForConsolidatedReminder(candidates);
  for (const g of held) skipped += g.members.length;

  for (const g of groups) {
    const primary = g.members[0].statement;
    const stageIdx = pickStageIndex(g.members[0].daysOverdue);
    const stage = STAGES[stageIdx];
    const ids = g.members.map((m) => m.statement.statement_number as string).join(", ");

    if (dry) {
      summary.push({ id: primary.id, stmt: ids, stage: stageIdx, tone: stage.toneLabel, channel: stage.whatsApp ? "email+wa" : "email", status: "would-send", reason: `${g.members.length} invoice${g.members.length > 1 ? "s" : ""} in one email` });
      continue;
    }

    // Capped for this run — leave it for the next one (it keeps its place at the front).
    if (sent + errors >= MAX_STATEMENT_SENDS_PER_RUN || Date.now() - startedAt > STOP_STARTING_AFTER_MS) {
      deferred += g.members.length;
      summary.push({ id: primary.id, stmt: ids, stage: stageIdx, tone: stage.toneLabel, channel: "—", status: "deferred", reason: "per-run send cap reached" });
      continue;
    }

    const r = await sendConsolidatedReminder(admin, {
      statements: g.members.map((m) => m.statement),
      appUrl, triggeredBy: "cron", triggeredByUserId: null, ccPools,
    });
    if (r.skipped) {
      // Not a failure: the link shows a payment that is waiting to be reconciled.
      skipped += g.members.length;
      summary.push({ id: primary.id, stmt: ids, stage: stageIdx, tone: r.toneLabel, channel: "—", status: "skip", reason: r.skipped });
    } else if (!r.emailSent && !r.whatsAppSent) {
      errors++;
      summary.push({ id: primary.id, stmt: ids, stage: stageIdx, tone: r.toneLabel, channel: "email+wa", status: "error", reason: r.errors[0] });
    } else {
      sent++;
      if (r.linkIssues?.length) linkIssues.push(...r.linkIssues);
      summary.push({
        id: primary.id, stmt: ids, stage: stageIdx, tone: r.toneLabel,
        channel: `${r.emailSent ? "email" : ""}${r.emailSent && r.whatsAppSent ? "+" : ""}${r.whatsAppSent ? "wa" : ""}`,
        status: "sent",
      });
    }
  }

  // ── Second pass: deposits, top-ups and ad-hoc PIs ──────────────────────
  // These live outside billing_statements and were historically undunned.
  // Handled by their own dispatcher so this cron's statement path — which
  // drives live monthly invoicing — stays untouched.
  const other = await runOtherReceivablesPass(admin, { dry, force, ccPools, startedAt });
  sent += other.sent; skipped += other.skipped; errors += other.errors; deferred += other.deferred;
  linkIssues.push(...other.linkIssues);

  // Booking aggregators: one email each, for everything they have not paid.
  const aggregatorResults = await sendAggregatorReminders(admin, { dry, force });
  sent += aggregatorResults.filter((r) => r.status === "sent").length;
  errors += aggregatorResults.filter((r) => r.status === "error").length;

  const todayIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
  await pingCronHealth("cron/payment-reminder", errors > 0 ? "error" : "ok", {
    sent, skipped, errors, deferred,
    elapsed_s: Math.round((Date.now() - startedAt) / 1000),
    undelivered: undelivered.length,
    ...(linkIssues.length > 0 ? { link_issues: linkIssues.join(", ") } : {}),
    ...(undelivered.length > 0 ? { undelivered_statements: undelivered.join(", ") } : {}),
  });
  return NextResponse.json({
    date: todayIst, dry,
    considered: (statements || []).length + other.considered,
    sent, skipped, errors, deferred,
    // Open receivables that were never delivered — excluded from dunning and
    // waiting on a resend. Surfaced at the top level so it can't hide inside
    // a long per-statement summary.
    // Sent without a Pay button (no working link could be secured) — accounts should reissue these.
    link_issue_count: linkIssues.length,
    link_issues: linkIssues,
    undelivered_count: undelivered.length,
    undelivered_statements: undelivered,
    summary, other_summary: other.summary, aggregator_summary: aggregatorResults,
  });
}

interface OtherPassOpts {
  dry: boolean;
  force: boolean;
  ccPools: CcPools;
  startedAt: number;
}

async function runOtherReceivablesPass(
  admin: SupabaseClient,
  { dry, force, ccPools, startedAt }: OtherPassOpts,
) {
  const rows = (await fetchDunnableReceivables(admin)).sort(byLeastRecentlyReminded);
  let sent = 0, skipped = 0, errors = 0, deferred = 0;
  const linkIssues: string[] = [];
  const summary: { kind: string; ref: string; stage: number; status: string; reason?: string }[] = [];

  for (const r of rows) {
    if (!r.followup_enabled) {
      skipped++;
      summary.push({ kind: r.kind, ref: r.reference, stage: -1, status: "skip", reason: "follow-up disabled" });
      continue;
    }
    if (!r.email && !r.phone) {
      skipped++;
      summary.push({ kind: r.kind, ref: r.reference, stage: -1, status: "skip", reason: "no contact" });
      continue;
    }
    if (!r.due_date) {
      skipped++;
      summary.push({ kind: r.kind, ref: r.reference, stage: -1, status: "skip", reason: "no due date" });
      continue;
    }

    const days = daysOverdueFromDueDate(r.due_date);
    const stageIdx = pickStageForKind(r.kind, days);
    const gate = shouldFire(r.kind, stageIdx, r.reminder_count, r.last_reminder_sent_at, force);
    if (!gate.fire) {
      skipped++;
      summary.push({ kind: r.kind, ref: r.reference, stage: stageIdx, status: "skip", reason: gate.reason });
      continue;
    }

    if (dry) {
      summary.push({ kind: r.kind, ref: r.reference, stage: stageIdx, status: "would-send" });
      continue;
    }

    if (sent + errors >= MAX_OTHER_SENDS_PER_RUN || Date.now() - startedAt > STOP_STARTING_AFTER_MS) {
      deferred++;
      summary.push({ kind: r.kind, ref: r.reference, stage: stageIdx, status: "deferred", reason: "per-run send cap reached" });
      continue;
    }

    const res = await sendReceivableReminder(admin, {
      kind: r.kind, id: r.id, reference: r.reference, partyName: r.party_name,
      email: r.email, phone: r.phone, amount: r.amount, dueDate: r.due_date,
      daysOverdue: days, stageIdx, payLinkUrl: r.payment_link_url, payLinkId: r.payment_link_id,
      triggeredBy: "cron", triggeredByUserId: null, ccPools,
    });
    if (res.skipped) {
      skipped++;
      summary.push({ kind: r.kind, ref: r.reference, stage: stageIdx, status: "skip", reason: res.skipped });
    } else if (!res.emailSent && !res.whatsAppSent) {
      errors++;
      summary.push({ kind: r.kind, ref: r.reference, stage: stageIdx, status: "error", reason: res.errors[0] });
    } else {
      sent++;
      if (res.linkIssue) linkIssues.push(r.reference);
      summary.push({ kind: r.kind, ref: r.reference, stage: stageIdx, status: "sent" });
    }
  }

  return { considered: rows.length, sent, skipped, errors, deferred, summary, linkIssues };
}
