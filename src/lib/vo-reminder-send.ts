/**
 * Sends the combined Virtual Office payment reminder planned by
 * vo-reminder-plan.ts. The decision lives there; this file only delivers.
 *
 * Safety, in order:
 *   - mode off (or unknown) returns before anything is read;
 *   - dry_run sends one internal digest and writes nothing;
 *   - off the production database every email goes to a single test sink
 *     address (no cc, no bcc, intended recipients printed in the body), and
 *     with no sink configured nothing is sent at all;
 *   - the statement of account must build or the party is skipped;
 *   - counters only move after an email was accepted.
 * No Razorpay link is created here: a statement that has no link yet is
 * emailed without a Pay button.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { EMAIL_FROM, EMAIL_REPLY_TO, resend } from "@/lib/mailer";
import { isProductionDatabase } from "@/lib/environment";
import { STAGES, SALES_CC_FROM_STAGE, ADMIN_CC_FROM_STAGE, daysOverdueFromDueDate, fetchCcPools, hasReachedCustomer, pickStageIndex, type CcPools } from "@/lib/payment-reminder";
import { fetchInvoiceAttachment, type ReminderAttachment } from "@/lib/reminder-invoice-attachment";
import { buildStatementOfAccountPdf } from "@/lib/statement-of-account-server";
import { currentFyStartYear } from "@/lib/statement-of-account";
import { loadAggregatorStatementOfAccount, loadCaseStatementOfAccount } from "@/lib/vo-statement-of-account-server";
import { loadVoReceivableRows, type VoReceivableRow } from "@/lib/vo-receivables-server";
import { buildVoReminderEmail } from "@/lib/vo-reminder-email";
import {
  parseVoReminderMode, planVoReminders,
  type VoReminderMode, type VoReminderPartyPlan, type VoReminderRow,
} from "@/lib/vo-reminder-plan";

export const VO_REMINDERS_MODE_SETTING = "vo_reminders_mode";
export const VO_REMINDERS_GO_LIVE_SETTING = "vo_reminders_go_live_at";
export const MAX_PARTIES_PER_RUN = 15;
export const MAX_INVOICE_ATTACHMENTS = 5;
const DIGEST_RECIPIENTS = ["admin@theworkvilla.com", "accounts@theworkvilla.com"];

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** An unparseable go-live date counts as unset, which holds every party. */
export function parseGoLive(value: string | null | undefined): string | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export interface Envelope { to: string[]; cc: string[]; subject: string; html: string }
export type SinkResult =
  | { blocked: false; envelope: Envelope }
  | { blocked: true; reason: string };

/**
 * Production passes the envelope through. Anywhere else the mail is redirected
 * to the sink, or blocked when there is none: a wrongly detected production
 * only ever fails towards sending nothing.
 */
export function applySink(env: Envelope, opts: { isProduction: boolean; sink: string | null | undefined }): SinkResult {
  if (opts.isProduction) return { blocked: false, envelope: env };
  const sink = (opts.sink ?? "").trim();
  if (!sink) return { blocked: true, reason: "Blocked on non-production: VO_REMINDER_TEST_SINK is not set" };
  const note = `<div style="border:2px solid #b45309;background:#fffbeb;padding:8px;margin-bottom:12px;font:12px Arial">`
    + `<strong>TEST: not sent to the customer.</strong><br>Would have gone to: ${esc(env.to.join(", ") || "(nobody)")}`
    + `<br>Cc: ${esc(env.cc.join(", ") || "(none)")}</div>`;
  return { blocked: false, envelope: { to: [sink], cc: [], subject: `[TEST] ${env.subject}`, html: note + env.html } };
}

/** Management and sales are copied on the same ladder as the contract reminders; a backlog first email copies accounts only. */
export function ccForPlan(stageIndex: number, pools: CcPools, cappedForBacklog: boolean, to: string | null): string[] {
  const stage = STAGES[Math.max(0, stageIndex)];
  const cc: string[] = [];
  if (stage.ccAccounts) cc.push(...pools.accounts);
  if (!cappedForBacklog) {
    if (stage.ccManagerAndAdmin) cc.push(...pools.managerAndAdmin);
    if (stageIndex >= ADMIN_CC_FROM_STAGE) cc.push(...pools.adminOnly);
    if (stageIndex >= SALES_CC_FROM_STAGE) cc.push(...pools.salesAndCoordinator);
  }
  return Array.from(new Set(cc.filter((e) => e && e !== to)));
}

interface StatementState {
  reminder_count: number;
  last_reminder_sent_at: string | null;
  reminder_enrolled_at: string | null;
  razorpay_payment_link_url: string | null;
  gst_invoice_number: string | null;
  gst_invoice_path: string | null;
}

const MISSING_COLUMN = (e: { code?: string; message?: string }) =>
  e.code === "42703" || e.code === "PGRST204" || /reminder_enrolled_at/.test(e.message ?? "");

/** Reads the reminder counters; works before the enrolment migration (every backlog row then reads as unsigned). */
async function loadStatementState(admin: SupabaseClient, ids: string[]): Promise<Map<string, StatementState>> {
  const out = new Map<string, StatementState>();
  const base = "id, reminder_count, last_reminder_sent_at, razorpay_payment_link_url, gst_invoice_number, gst_invoice_path";
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    let res: { data: unknown[] | null; error: { code?: string; message: string } | null } =
      await admin.from("billing_statements").select(`${base}, reminder_enrolled_at`).in("id", chunk);
    if (res.error && MISSING_COLUMN(res.error)) res = await admin.from("billing_statements").select(base).in("id", chunk);
    if (res.error) throw new Error(`Could not read reminder state: ${res.error.message}`);
    for (const r of (res.data ?? []) as unknown as Array<Record<string, unknown>>) {
      out.set(r.id as string, {
        reminder_count: Number(r.reminder_count ?? 0),
        last_reminder_sent_at: (r.last_reminder_sent_at as string | null) ?? null,
        reminder_enrolled_at: (r.reminder_enrolled_at as string | null) ?? null,
        razorpay_payment_link_url: (r.razorpay_payment_link_url as string | null) ?? null,
        gst_invoice_number: (r.gst_invoice_number as string | null) ?? null,
        gst_invoice_path: (r.gst_invoice_path as string | null) ?? null,
      });
    }
  }
  return out;
}

export function toReminderRow(r: VoReceivableRow, s: StatementState | undefined): VoReminderRow {
  return {
    id: r.id, statement_number: r.statement_number, statement_type: r.statement_type,
    due_date: r.due_date, balance_due: r.balance_due, created_at: r.created_at,
    delivered: hasReachedCustomer(r), on_hold: !!r.held_at,
    reminder_count: s?.reminder_count ?? 0, last_reminder_sent_at: s?.last_reminder_sent_at ?? null,
    reminder_enrolled_at: s?.reminder_enrolled_at ?? null,
    case_number: r.case_number, client_name: r.client_name,
    party: { key: r.party.key, name: r.party.name, heldReason: r.party.heldReason },
  };
}

async function buildStatementPdf(admin: SupabaseClient, partyKey: string, firstCaseId: string | null): Promise<ReminderAttachment> {
  const fy = currentFyStartYear();
  let result;
  if (partyKey.startsWith("agg:")) result = await loadAggregatorStatementOfAccount(admin, partyKey.slice(4), fy);
  else if (firstCaseId) result = await loadCaseStatementOfAccount(admin, firstCaseId, fy);
  else throw new Error("No case to build the statement from");
  return { filename: `Statement-of-Account-${result.ledger.range.label.replace(/[^A-Za-z0-9]+/g, "-")}.pdf`, content: Buffer.from(buildStatementOfAccountPdf(result)), contentType: "application/pdf" };
}

export interface PartyOutcome {
  partyKey: string; partyName: string; decision: string; reason: string | null;
  invoices: number; total: number; result?: "sent" | "failed" | "blocked" | "skipped"; detail?: string;
}
export interface RunReport {
  mode: VoReminderMode; today: string; parties: PartyOutcome[]; deferred: number; digestSent: boolean;
}

export interface RunOptions {
  now?: Date;
  /** Cautious override from the URL: turns live into dry_run, never the reverse. */
  forceDry?: boolean;
  deadlineMs?: number;
}

export interface VoReminderContext {
  mode: VoReminderMode;
  goLiveAt: string | null;
  today: string;
  now: Date;
  plans: VoReminderPartyPlan[];
  rows: VoReminderRow[];
  contact: Map<string, { email: string | null; caseId: string | null }>;
  state: Map<string, StatementState>;
}

/** Reads settings, receivables and counters and plans every party. Writes nothing. */
export async function loadVoReminderContext(admin: SupabaseClient, now: Date, opts: { planAs?: VoReminderMode } = {}): Promise<VoReminderContext> {
  const today = new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  const { data: setRows } = await admin.from("app_settings").select("key, value")
    .in("key", [VO_REMINDERS_MODE_SETTING, VO_REMINDERS_GO_LIVE_SETTING]);
  const setting = (k: string) => ((setRows ?? []) as { key: string; value: string | null }[]).find((r) => r.key === k)?.value ?? null;
  const mode = parseVoReminderMode(setting(VO_REMINDERS_MODE_SETTING));
  const goLiveAt = parseGoLive(setting(VO_REMINDERS_GO_LIVE_SETTING));
  const receivables = await loadVoReceivableRows(admin);
  const state = await loadStatementState(admin, receivables.map((r) => r.id));
  const rows = receivables.map((r) => toReminderRow(r, state.get(r.id)));
  const plans = planVoReminders(rows, { mode: opts.planAs ?? mode, goLiveAt }, now);
  const contact = new Map<string, { email: string | null; caseId: string | null }>();
  for (const r of receivables) if (r.party.key && !contact.has(r.party.key)) contact.set(r.party.key, { email: r.party.email, caseId: r.case_id });
  return { mode, goLiveAt, today, now, plans, rows, contact, state };
}

/** The stored mode alone; a missing row or read failure counts as off. */
export async function readVoRemindersMode(admin: SupabaseClient): Promise<VoReminderMode> {
  const { data } = await admin.from("app_settings").select("key, value").in("key", [VO_REMINDERS_MODE_SETTING]);
  return parseVoReminderMode(((data ?? []) as { value: string | null }[])[0]?.value ?? null);
}

export async function runVoReminders(admin: SupabaseClient, opts: RunOptions): Promise<RunReport> {
  const now = opts.now ?? new Date();
  const today = new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  // Read the mode alone first: off must not touch receivables at all.
  let mode = await readVoRemindersMode(admin);
  if (opts.forceDry && mode === "live") mode = "dry_run";
  if (mode === "off") return { mode, today, parties: [], deferred: 0, digestSent: false };

  const ctx = await loadVoReminderContext(admin, now, { planAs: mode });
  const { plans, contact, state } = ctx;

  const isProduction = isProductionDatabase();
  const sink = process.env.VO_REMINDER_TEST_SINK;
  const parties: PartyOutcome[] = [];
  let started = 0;
  let deferred = 0;
  const pools = mode === "live" && plans.some((p) => p.willSend) ? await fetchCcPools(admin) : null;

  for (const p of plans) {
    const out: PartyOutcome = { partyKey: p.partyKey, partyName: p.partyName, decision: p.decision, reason: p.reason, invoices: p.rows.length, total: p.totalBalance };
    parties.push(out);
    if (!p.willSend || !pools) continue;
    if (started >= MAX_PARTIES_PER_RUN || (opts.deadlineMs !== undefined && Date.now() > opts.deadlineMs)) { deferred++; out.result = "skipped"; out.detail = "Deferred to the next run"; continue; }
    started++;
    try {
      const r = await sendParty(admin, p, { today, now, pools, isProduction, sink, contact: contact.get(p.partyKey) ?? null, state, trigger: { by: "cron" } });
      out.result = r.result; out.detail = r.detail;
    } catch (e) {
      out.result = "failed"; out.detail = e instanceof Error ? e.message : String(e);
    }
  }

  const digestSent = await sendDigest(mode, today, parties, deferred, { isProduction, sink });
  return { mode, today, parties, deferred, digestSent };
}

/**
 * A person pressing Send: ignores the day ladder, the 48h gap and the mode,
 * but never a held party (unsigned backlog, missing go-live, unresolved party).
 */
export function manualPlanFor(ctx: VoReminderContext, partyKey: string): { plan: VoReminderPartyPlan } | { error: string; status: 404 | 409 } {
  const found = planVoReminders(ctx.rows, { mode: "live", goLiveAt: ctx.goLiveAt }, ctx.now).find((p) => p.partyKey === partyKey);
  if (!found) return { error: "No unpaid invoices for this party", status: 404 };
  if (found.decision === "held") return { error: found.reason ?? "This party is on hold", status: 409 };
  if (found.rows.length === 0) return { error: found.reason ?? "Nothing to remind about", status: 409 };
  const days = found.rows.map((r) => (r.due_date ? daysOverdueFromDueDate(r.due_date, ctx.now) : -1));
  const stageIndex = found.decision === "send" ? found.stageIndex : Math.max(0, pickStageIndex(Math.max(...days)));
  const stampIds = found.decision === "send" ? found.stampIds : found.rows.filter((r) => r.due_date && daysOverdueFromDueDate(r.due_date, ctx.now) >= 0).map((r) => r.id);
  return { plan: { ...found, decision: "send", reason: null, stageIndex, stampIds, willSend: true } };
}

export interface SendContext {
  today: string; now: Date; pools: CcPools; isProduction: boolean; sink: string | undefined;
  contact: { email: string | null; caseId: string | null } | null; state: Map<string, StatementState>;
  trigger: { by: "cron" | "manual"; userId?: string };
}

export async function sendParty(admin: SupabaseClient, p: VoReminderPartyPlan, ctx: SendContext): Promise<{ result: "sent" | "failed" | "blocked" | "skipped"; detail?: string }> {
  const to = ctx.contact?.email?.trim() || null;
  if (!to) return { result: "skipped", detail: "No email address for this party" };

  let statementPdf: ReminderAttachment;
  try { statementPdf = await buildStatementPdf(admin, p.partyKey, ctx.contact?.caseId ?? null); }
  catch (e) { return { result: "skipped", detail: `Statement of account could not be built: ${e instanceof Error ? e.message : e}` }; }

  const emailRows = p.rows.map((r) => ({ ...r, pay_url: ctx.state.get(r.id)?.razorpay_payment_link_url ?? null }));
  const mail = buildVoReminderEmail(p, emailRows, ctx.today);
  const invoicePdfs: ReminderAttachment[] = [];
  for (const r of p.rows.slice(0, MAX_INVOICE_ATTACHMENTS)) {
    const s = ctx.state.get(r.id);
    const a = await fetchInvoiceAttachment(admin, { id: r.id, gst_invoice_number: s?.gst_invoice_number ?? null, gst_invoice_path: s?.gst_invoice_path ?? null });
    if (a) invoicePdfs.push(a);
  }

  const cc = ccForPlan(p.stageIndex, ctx.pools, p.cappedForBacklog, to);
  const sunk = applySink({ to: [to], cc, subject: mail.subject, html: mail.html }, { isProduction: ctx.isProduction, sink: ctx.sink });
  const history = (status: "sent" | "failed", error: string | null) => p.rows.map((r) => ({
    billing_statement_id: r.id, stage_index: p.stageIndex, stage_label: mail.toneLabel, channel: "email",
    recipient: to, status, error, triggered_by: ctx.trigger.by, triggered_by_user_id: ctx.trigger.userId ?? null,
  }));
  if (sunk.blocked) {
    const { error } = await admin.from("billing_reminder_sends").insert(history("failed", sunk.reason));
    if (error) console.error("[vo-reminder] history insert failed:", error.message);
    return { result: "blocked", detail: sunk.reason };
  }

  let failure: string | null = null;
  try {
    const r = await resend.emails.send({
      from: EMAIL_FROM, replyTo: EMAIL_REPLY_TO,
      to: sunk.envelope.to, cc: sunk.envelope.cc.length ? sunk.envelope.cc : undefined,
      subject: sunk.envelope.subject, html: sunk.envelope.html,
      attachments: [statementPdf, ...invoicePdfs],
    });
    if (r.error) failure = r.error.message || JSON.stringify(r.error);
  } catch (e) { failure = e instanceof Error ? e.message : String(e); }

  const { error: hErr } = await admin.from("billing_reminder_sends").insert(history(failure ? "failed" : "sent", failure));
  if (hErr) console.error("[vo-reminder] history insert failed:", hErr.message);
  if (failure) return { result: "failed", detail: failure };

  // Only now do counters move, and only for invoices already due: a pre-due
  // invoice listed in the email keeps its place in the ladder.
  for (const id of p.stampIds) {
    const row = p.rows.find((r) => r.id === id);
    if (!row?.due_date) continue;
    const own = pickStageIndex(daysOverdueFromDueDate(row.due_date));
    const count = Math.max(row.reminder_count, Math.min(own, p.stageIndex) + 1);
    const { error } = await admin.from("billing_statements")
      .update({ reminder_count: count, last_reminder_sent_at: ctx.now.toISOString() }).eq("id", id);
    if (error) console.error("[vo-reminder] stamp failed:", error.message);
  }
  return { result: "sent" };
}

async function sendDigest(
  mode: VoReminderMode, today: string, parties: PartyOutcome[], deferred: number,
  ctx: { isProduction: boolean; sink: string | undefined }
): Promise<boolean> {
  const interesting = parties.filter((p) => p.decision !== "wait" || p.result);
  if (interesting.length === 0) return false;
  const li = interesting.map((p) =>
    `<li><strong>${esc(p.partyName)}</strong>: ${esc(p.decision)}${p.reason ? ` (${esc(p.reason)})` : ""}, ${p.invoices} invoice(s), ₹${p.total.toLocaleString("en-IN")}${p.result ? ` → ${esc(p.result)}${p.detail ? `: ${esc(p.detail)}` : ""}` : ""}</li>`).join("");
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px"><p>VO payment reminders, ${esc(today)} (${esc(mode)}${mode === "dry_run" ? ": nothing was sent to customers" : ""}).</p><ul>${li}</ul>${deferred ? `<p>${deferred} deferred to the next run.</p>` : ""}</div>`;
  const sunk = applySink({ to: DIGEST_RECIPIENTS, cc: [], subject: `VO reminders ${mode}: ${today}`, html }, ctx);
  if (sunk.blocked) return false;
  try {
    const r = await resend.emails.send({ from: EMAIL_FROM, to: sunk.envelope.to, subject: sunk.envelope.subject, html: sunk.envelope.html });
    return !r.error;
  } catch { return false; }
}
