/**
 * Weekly "log your consumption" reminder — the pure rules.
 *
 * A centre counts as silent when it has no active consumption log in the last
 * `SILENT_AFTER_DAYS` days (or has never logged). Voided logs do not count.
 * Item history on vendor bills reads these logs, so a silent centre shows
 * "No usage logged" on everything bought for it.
 */

export const SILENT_AFTER_DAYS = 14;

export const REMINDER_MODES = ["off", "dry_run", "live"] as const;
export type ReminderMode = (typeof REMINDER_MODES)[number];

/** Anything that is not a known mode reads as dry_run, so an unset or mistyped setting never emails anyone. */
export function parseReminderMode(value: string | null | undefined): ReminderMode {
  return (REMINDER_MODES as readonly string[]).includes(value ?? "") ? (value as ReminderMode) : "dry_run";
}

export interface CentreLastLog {
  locationId: string;
  name: string;
  /** ISO time of the latest active log, or null if the centre has never logged. */
  lastLoggedAt: string | null;
}

export interface SilentCentre extends CentreLastLog {
  /** Whole days since the last log; null when never logged. */
  daysSince: number | null;
}

export function findSilentCentres(centres: CentreLastLog[], now: Date, silentAfterDays = SILENT_AFTER_DAYS): SilentCentre[] {
  const out: SilentCentre[] = [];
  for (const c of centres) {
    if (!c.lastLoggedAt) {
      out.push({ ...c, daysSince: null });
      continue;
    }
    const days = Math.floor((now.getTime() - new Date(c.lastLoggedAt).getTime()) / 86_400_000);
    if (days >= silentAfterDays) out.push({ ...c, daysSince: days });
  }
  // Never-logged first, then longest silent.
  return out.sort((a, b) => (b.daysSince ?? Infinity) - (a.daysSince ?? Infinity) || a.name.localeCompare(b.name));
}

export interface Assignment {
  userId: string;
  email: string | null;
  fullName: string | null;
  locationId: string;
}

export interface Recipient {
  userId: string;
  email: string;
  fullName: string | null;
  centres: SilentCentre[];
}

/** One entry per person, listing only the silent centres they are assigned to. People without an email are skipped. */
export function buildRecipients(assignments: Assignment[], silent: SilentCentre[]): Recipient[] {
  const byLocation = new Map(silent.map((c) => [c.locationId, c]));
  const people = new Map<string, Recipient>();
  for (const a of assignments) {
    const centre = byLocation.get(a.locationId);
    if (!centre || !a.email) continue;
    const r = people.get(a.userId) ?? { userId: a.userId, email: a.email, fullName: a.fullName, centres: [] };
    if (!r.centres.some((c) => c.locationId === centre.locationId)) r.centres.push(centre);
    people.set(a.userId, r);
  }
  return [...people.values()].map((r) => ({ ...r, centres: [...r.centres].sort((a, b) => (b.daysSince ?? Infinity) - (a.daysSince ?? Infinity) || a.name.localeCompare(b.name)) }));
}
