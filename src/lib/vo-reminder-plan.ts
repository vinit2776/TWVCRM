/**
 * Who gets a Virtual Office payment reminder today, and what it covers.
 *
 * One email per billed party carrying every eligible invoice (including ones
 * not yet due), triggered when at least one invoice passes its own stage gate.
 * Pure: no clock, database or network. The caller passes `now`.
 *
 * Fail-closed rules (a party is HELD, not emailed, when any applies):
 *   - the mode is not "live" (off/unknown sends nothing; dry_run only reports);
 *   - the go-live date is not set (nothing is eligible without it);
 *   - the party has backlog (an invoice created before go-live) that nobody
 *     has signed off, so no email or attached total carries unapproved invoices;
 *   - the party could not be determined for an invoice.
 */
import { STAGES, pickStageIndex } from "@/lib/payment-reminder";

export type VoReminderMode = "off" | "dry_run" | "live";

/** Missing or unknown is off, so a typo can never switch reminders on. */
export function parseVoReminderMode(value: string | null | undefined): VoReminderMode {
  return value === "dry_run" || value === "live" ? value : "off";
}

export interface VoReminderRow {
  id: string;
  statement_number: string | null;
  statement_type: string;
  due_date: string | null; // YYYY-MM-DD
  balance_due: number;
  created_at: string;
  /** Reached the customer (sent stamp), as hasReachedCustomer(). */
  delivered: boolean;
  /** Put on hold by accounts: never chased. */
  on_hold: boolean;
  reminder_count: number;
  last_reminder_sent_at: string | null;
  /** Set when an admin signed off this backlog invoice. */
  reminder_enrolled_at: string | null;
  /** A case ad-hoc invoice the old cron already chases: never backlog. */
  backlog_exempt?: boolean;
  case_number: string | null;
  client_name: string | null;
  party: { key: string | null; name: string; heldReason: string | null };
}

export interface VoReminderSettings {
  mode: VoReminderMode;
  /** Invoices created before this are backlog. Null: nothing is eligible. */
  goLiveAt: string | null;
}

export type PartyDecision = "send" | "wait" | "held";

export interface VoReminderPartyPlan {
  partyKey: string;
  partyName: string;
  decision: PartyDecision;
  /** Plain-words reason for wait and held. */
  reason: string | null;
  /** Every eligible invoice, oldest due first: all of these go in the email. */
  rows: VoReminderRow[];
  /** Rows whose counters advance after a send (due today or earlier). */
  stampIds: string[];
  /** Index into STAGES that sets tone, CC and WhatsApp. -1 when nothing is due. */
  stageIndex: number;
  /** First email after backlog sign-off: wording capped, management not copied. */
  cappedForBacklog: boolean;
  totalBalance: number;
  overdueBalance: number;
  /** Delivered-never invoices of this party: need a person, never a reminder. */
  undelivered: string[];
  /** True only in live mode; dry_run reports the same decision without sending. */
  willSend: boolean;
}

const MS_DAY = 86_400_000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const PARTY_THROTTLE_HOURS = 48;
/** Wording after a backlog sign-off never goes past "Gentle reminder". */
export const BACKLOG_STAGE_CAP = 1;

const istDay = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
const daysBetween = (fromYmd: string, toYmd: string) =>
  Math.floor((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / MS_DAY);

/** An invoice passes its own gate on the same rules as the contract ladder. */
export function rowGate(row: VoReminderRow, today: string, now: Date): { fire: boolean; daysOverdue: number | null } {
  if (!row.due_date) return { fire: false, daysOverdue: null };
  const daysOverdue = daysBetween(row.due_date, today);
  const idx = pickStageIndex(daysOverdue);
  if (idx < 0) return { fire: false, daysOverdue };
  // Renewal bills are listed and totalled but do not start an email: the
  // renewal cron chases them on its own cadence.
  if (row.statement_type === "vo_renewal") return { fire: false, daysOverdue };
  const sinceLast = row.last_reminder_sent_at ? now.getTime() - Date.parse(row.last_reminder_sent_at) : null;
  if (idx >= row.reminder_count) {
    return { fire: sinceLast === null || sinceLast >= PARTY_THROTTLE_HOURS * 3_600_000, daysOverdue };
  }
  const stage = STAGES[idx];
  const perpetual = stage.perpetualEveryDays !== undefined && idx === STAGES.length - 1;
  if (!perpetual) return { fire: false, daysOverdue };
  return { fire: sinceLast === null || sinceLast >= (stage.perpetualEveryDays as number) * MS_DAY, daysOverdue };
}

const byOldestDue = (a: VoReminderRow, b: VoReminderRow) =>
  a.due_date === b.due_date ? (a.statement_number ?? "").localeCompare(b.statement_number ?? "")
  : !a.due_date ? 1 : !b.due_date ? -1 : a.due_date < b.due_date ? -1 : 1;

export function planVoReminders(
  rows: readonly VoReminderRow[],
  settings: VoReminderSettings,
  now: Date
): VoReminderPartyPlan[] {
  const today = istDay(now);
  const byParty = new Map<string, VoReminderRow[]>();
  const unresolved: VoReminderRow[] = [];
  for (const r of rows) {
    if (!r.party.key) unresolved.push(r);
    else byParty.set(r.party.key, [...(byParty.get(r.party.key) ?? []), r]);
  }

  const plans: VoReminderPartyPlan[] = [];

  for (const r of unresolved) {
    plans.push({
      partyKey: `unresolved:${r.id}`, partyName: r.party.name, decision: "held",
      reason: r.party.heldReason ?? "Cannot tell who this invoice is billed to",
      rows: [], stampIds: [], stageIndex: -1, cappedForBacklog: false,
      totalBalance: r.balance_due, overdueBalance: 0, undelivered: [], willSend: false,
    });
  }

  for (const [partyKey, all] of byParty) {
    const undelivered = all.filter((r) => !r.delivered && !r.on_hold && r.balance_due > 0).map((r) => r.statement_number ?? r.id);
    const eligible = all.filter((r) => r.delivered && !r.on_hold && r.balance_due > 0).sort(byOldestDue);
    const partyName = all[0].party.name;
    const totalBalance = eligible.reduce((s, r) => s + r.balance_due, 0);
    const overdueBalance = eligible.filter((r) => r.due_date && r.due_date < today).reduce((s, r) => s + r.balance_due, 0);

    const base: VoReminderPartyPlan = {
      partyKey, partyName, decision: "wait", reason: null, rows: eligible, stampIds: [], stageIndex: -1,
      cappedForBacklog: false, totalBalance, overdueBalance, undelivered, willSend: false,
    };
    if (eligible.length === 0) {
      plans.push({ ...base, reason: "No delivered, unpaid invoices" });
      continue;
    }

    // Backlog: everything is backlog while go-live is unset.
    if (!settings.goLiveAt) {
      plans.push({ ...base, decision: "held", reason: "The reminder go-live date is not set" });
      continue;
    }
    const backlog = eligible.filter((r) => !r.backlog_exempt && r.created_at < (settings.goLiveAt as string));
    const unsigned = backlog.filter((r) => !r.reminder_enrolled_at);
    if (unsigned.length > 0) {
      plans.push({
        ...base, decision: "held",
        reason: `${unsigned.length} older invoice${unsigned.length === 1 ? "" : "s"} awaiting sign-off before reminders start`,
      });
      continue;
    }

    const gates = eligible.map((r) => ({ r, g: rowGate(r, today, now) }));
    const triggers = gates.filter((x) => x.g.fire);
    const lastSent = Math.max(0, ...eligible.map((r) => (r.last_reminder_sent_at ? Date.parse(r.last_reminder_sent_at) : 0)));
    if (triggers.length === 0) {
      plans.push({ ...base, reason: "Nothing is due for a reminder today" });
      continue;
    }
    if (lastSent && now.getTime() - lastSent < PARTY_THROTTLE_HOURS * 3_600_000) {
      plans.push({ ...base, reason: `Emailed within the last ${PARTY_THROTTLE_HOURS} hours` });
      continue;
    }

    // Tone follows the most overdue invoice; after a sign-off the first email is capped.
    const maxDays = Math.max(...gates.map((x) => x.g.daysOverdue ?? -1));
    let stageIndex = pickStageIndex(maxDays);
    const firstEmailAfterSignOff = backlog.length > 0 && backlog.every((r) => r.reminder_count === 0);
    if (firstEmailAfterSignOff) stageIndex = Math.min(stageIndex, BACKLOG_STAGE_CAP);

    plans.push({
      ...base,
      decision: "send",
      stageIndex,
      cappedForBacklog: firstEmailAfterSignOff,
      stampIds: eligible.filter((r) => r.due_date && r.due_date <= today).map((r) => r.id),
      willSend: settings.mode === "live",
      reason: settings.mode === "live" ? null : settings.mode === "dry_run" ? "Dry run: would send" : "Reminders are off",
    });
  }

  return plans.sort((a, b) => a.partyName.localeCompare(b.partyName));
}
