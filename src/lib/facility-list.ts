// Grouping rules for the Tasks / Work Orders list. Pure, so they can be tested.
// Days are IST calendar days, whatever the viewer's own time zone is.

export const OLD_AFTER_DAYS = 30;
const SOON_DAYS = 2;
const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 5.5 * 3_600_000;

const OPEN = new Set(["new", "acknowledged", "in_progress", "reopened"]);

export interface ListTicket {
  status: string;
  priority: string;
  reported_at: string;
  sla_target_at?: string | null;
  assigned_to?: string | null;
  assignee?: { role?: string | null } | null;
}

const istDay = (ms: number) => Math.floor((ms + IST_OFFSET_MS) / DAY_MS);

export const isOpenTicket = (t: ListTicket) => OPEN.has(t.status);
export const isHighPriority = (t: ListTicket) => t.priority === "high" || t.priority === "critical";
export const isRaisedToday = (t: ListTicket, now: number) => istDay(Date.parse(t.reported_at)) === istDay(now);

export type Due =
  | { kind: "none" }
  | { kind: "late"; days: number }
  | { kind: "left"; days: number };

export function dueState(t: ListTicket, now: number): Due {
  if (!t.sla_target_at) return { kind: "none" };
  const target = Date.parse(t.sla_target_at);
  return target < now
    ? { kind: "late", days: istDay(now) - istDay(target) }
    : { kind: "left", days: istDay(target) - istDay(now) };
}

export const isPastTarget = (t: ListTicket, now: number) => isOpenTicket(t) && dueState(t, now).kind === "late";
export const isDueToday = (t: ListTicket, now: number) => {
  const d = dueState(t, now);
  return isOpenTicket(t) && d.kind === "left" && d.days === 0;
};

export interface Sections<T> {
  /** Everything raised today, open or finished. */
  today: T[];
  urgent: T[];
  soon: T[];
  recentlyLate: T[];
  later: T[];
  old: T[];
}

/** Each ticket lands in one section at most. Finished tickets show only if raised today. */
export function sectionTickets<T extends ListTicket>(tickets: T[], now: number): Sections<T> {
  const out: Sections<T> = { today: [], urgent: [], soon: [], recentlyLate: [], later: [], old: [] };
  for (const t of tickets) {
    if (isRaisedToday(t, now)) { out.today.push(t); continue; }
    if (!isOpenTicket(t)) continue;
    const d = dueState(t, now);
    if (d.kind === "late" && d.days > OLD_AFTER_DAYS) out.old.push(t);
    else if (isHighPriority(t)) out.urgent.push(t);
    else if (d.kind === "late") out.recentlyLate.push(t);
    else if (d.kind === "left" && d.days <= SOON_DAYS) out.soon.push(t);
    else out.later.push(t);
  }
  const byDue = (a: T, b: T) => dueAt(a) - dueAt(b);
  out.urgent.sort(byDue);
  out.soon.sort(byDue);
  out.later.sort(byDue);
  out.recentlyLate.sort((a, b) => dueAt(b) - dueAt(a));
  out.old.sort(byDue);
  return out;
}

const dueAt = (t: ListTicket) => (t.sla_target_at ? Date.parse(t.sla_target_at) : Number.MAX_SAFE_INTEGER);

/** Oldest target first, so the most overdue lead. */
export const sortByDue = <T extends ListTicket>(tickets: T[]) => [...tickets].sort((a, b) => dueAt(a) - dueAt(b));

export const TEAMS = [
  { key: "it", label: "IT" },
  { key: "office_admin", label: "Office admin" },
  { key: "floor", label: "Floor managers" },
  { key: "management", label: "Management" },
  { key: "others", label: "Others" },
  { key: "unclaimed", label: "Unclaimed" },
] as const;
export type TeamKey = (typeof TEAMS)[number]["key"];

/** The team that owns a ticket is the team of the person it is assigned to. */
export function teamOf(t: ListTicket): TeamKey {
  if (!t.assigned_to) return "unclaimed";
  switch (t.assignee?.role) {
    case "it_manager":
    case "it_technician": return "it";
    case "office_admin": return "office_admin";
    case "floor_manager": return "floor";
    case "admin":
    case "manager": return "management";
    default: return "others";
  }
}
