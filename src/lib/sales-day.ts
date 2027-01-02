// The admin dashboard's "leads by day" panel: every lead that came in on a day is acted upon,
// not acted upon, or junk. Pure rules; the queries are in api/dashboard/sales-day.

import { NON_EVENT_SUBJECTS } from "@/lib/lead-stale";
import { istDayKey } from "@/lib/lead-days";

export type SalesDayBucket = "acted" | "not_acted" | "junk";

export interface SalesDayLead {
  id: string;
  name: string;
  source: string;
  status: string;
  junk_reason: string | null;
  created_at: string;
}
export interface SalesDayEnquiry {
  id: string;
  lead_id: string;
  source: string;
  received_at: string;
  resolved_by: string | null;
  resolution_outcome: string | null;
}
export interface SalesDayActivity {
  lead_id: string;
  type: string;
  subject: string | null;
  call_outcome: string | null;
  created_at: string;
  created_by: string | null;
}
/** A proposal, room booking or enquiry update: the lead has been dealt with. */
export interface SalesDayTouch {
  lead_id: string;
  at: string;
  label: string;
}

export interface SalesDayRow {
  leadId: string;
  name: string;
  source: string;
  /** The person had enquired before this day. */
  repeat: boolean;
  bucket: SalesDayBucket;
  cameInAt: string;
  /** The latest thing done, or null when nothing has been. */
  done: { label: string; at: string } | null;
  junkReason: string | null;
}

// Written to the timeline by the system or by the booking desk, not work on an enquiry.
const AUTOMATIC = [
  /^(WhatsApp|SMS|Email) (Delivered|Failed|Read|Sent)/,
  /^Conference Room Booking/,
  /^(Booking confirmation|Payment link) sent for TWV-B-/,
  /^(Checked In|Checked Out|Booking Cancelled|No-Show|Customer Feedback|Charge added) —/,
  /^Archived automatically$/,
  /^Kept informed$/,
];

/** Did a person do something about the lead? */
export function isSalesAction(a: Pick<SalesDayActivity, "subject" | "created_by">): boolean {
  if (!a.created_by) return false;
  const subject = a.subject ?? "";
  if ((NON_EVENT_SUBJECTS as readonly string[]).includes(subject)) return false;
  return !AUTOMATIC.some((re) => re.test(subject));
}

const TYPE_LABELS: Record<string, string> = { call: "Call", meeting: "Meeting", note: "Note", email: "Email", tour: "Tour" };

function actionLabel(a: SalesDayActivity): string {
  if (a.subject) return a.subject;
  // Some calls are saved with the outcome only.
  if (a.type === "call" && a.call_outcome) return `Call: ${a.call_outcome.replace(/_/g, " ")}`;
  return TYPE_LABELS[a.type] ?? a.type;
}

export interface BuildInput {
  /** Leads that came in, plus the leads behind the enquiries. */
  leads: SalesDayLead[];
  /** Enquiries received in the period. */
  enquiries: SalesDayEnquiry[];
  /** All activities of those leads. */
  activities: SalesDayActivity[];
  touches: SalesDayTouch[];
}

/**
 * One row per lead per IST day it came in, for the days from `from` to `to` inclusive. A lead
 * "came in" on the day it was created, and again on any later day it sent an enquiry.
 */
export function buildSalesDayRows(input: BuildInput, from: string, to: string): SalesDayRow[] {
  const inRange = (day: string) => day >= from && day <= to;
  const leads = new Map(input.leads.map((l) => [l.id, l]));

  const arrivals = new Map<string, { lead: SalesDayLead; day: string; at: string; enquiries: SalesDayEnquiry[] }>();
  for (const lead of input.leads) {
    const day = istDayKey(lead.created_at);
    if (inRange(day)) arrivals.set(`${lead.id}|${day}`, { lead, day, at: lead.created_at, enquiries: [] });
  }
  for (const e of input.enquiries) {
    const lead = leads.get(e.lead_id);
    const day = istDayKey(e.received_at);
    if (!lead || !inRange(day)) continue;
    const key = `${lead.id}|${day}`;
    const arrival = arrivals.get(key) ?? { lead, day, at: e.received_at, enquiries: [] };
    arrival.enquiries.push(e);
    arrivals.set(key, arrival);
  }

  const done = new Map<string, { label: string; at: string }[]>();
  const add = (leadId: string, label: string, at: string) => (done.get(leadId) ?? done.set(leadId, []).get(leadId)!).push({ label, at });
  for (const a of input.activities) if (isSalesAction(a)) add(a.lead_id, actionLabel(a), a.created_at);
  for (const t of input.touches) add(t.lead_id, t.label, t.at);

  return [...arrivals.values()]
    .map(({ lead, day, at, enquiries }): SalesDayRow => {
      const repeat = istDayKey(lead.created_at) < day;
      // A first-time lead counts anything ever done; a repeat enquiry only what was done after it.
      const since = repeat ? Date.parse(at) : 0;
      const actions = (done.get(lead.id) ?? []).filter((d) => Date.parse(d.at) >= since);
      // Someone closing the enquiry by hand is also an action.
      for (const e of enquiries) {
        if (e.resolved_by && e.resolution_outcome !== "spam") actions.push({ label: "Enquiry closed", at });
      }
      const latest = actions.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0] ?? null;
      const junk = lead.status === "junk" || (enquiries.length > 0 && enquiries.every((e) => e.resolution_outcome === "spam"));
      return {
        leadId: lead.id,
        name: lead.name,
        source: enquiries[0]?.source ?? lead.source,
        repeat,
        bucket: junk ? "junk" : latest ? "acted" : "not_acted",
        cameInAt: at,
        done: latest,
        junkReason: junk ? lead.junk_reason : null,
      };
    })
    .sort((a, b) => Date.parse(a.cameInAt) - Date.parse(b.cameInAt));
}

export function countBuckets(rows: SalesDayRow[]) {
  const count = (b: SalesDayBucket) => rows.filter((r) => r.bucket === b).length;
  return { total: rows.length, acted: count("acted"), notActed: count("not_acted"), junk: count("junk") };
}

/** Leads still waiting from before `day`: nothing done, and not closed since. */
export function stillWaiting(rows: SalesDayRow[], leads: SalesDayLead[]): SalesDayRow[] {
  const closed = new Set(leads.filter((l) => ["won", "lost", "junk"].includes(l.status)).map((l) => l.id));
  // One line per lead: its oldest unanswered arrival.
  const seen = new Set<string>();
  return rows.filter((r) => {
    if (r.bucket !== "not_acted" || closed.has(r.leadId) || seen.has(r.leadId)) return false;
    seen.add(r.leadId);
    return true;
  });
}

export interface WorkActivity extends SalesDayActivity {
  follow_up_date: string | null;
  meeting_start_at: string | null;
  tour_outcome: string | null;
}

export interface PersonWork {
  userId: string;
  calls: number;
  /** Calls saved without saying how they went. */
  callsNoOutcome: number;
  leadsWorked: number;
  followUpsSet: number;
  proposals: number;
}

/** What each person did on the day. `activities` and `proposals` are already limited to it. */
export function workByPerson(activities: WorkActivity[], proposals: { created_by: string | null }[]): PersonWork[] {
  const people = new Map<string, PersonWork & { leads: Set<string> }>();
  const person = (id: string) =>
    people.get(id) ??
    people.set(id, { userId: id, calls: 0, callsNoOutcome: 0, leadsWorked: 0, followUpsSet: 0, proposals: 0, leads: new Set() }).get(id)!;
  for (const a of activities) {
    if (!isSalesAction(a)) continue;
    const p = person(a.created_by!);
    p.leads.add(a.lead_id);
    if (a.type === "call") {
      p.calls += 1;
      if (!a.call_outcome && a.subject !== "Spoke" && a.subject !== "No answer") p.callsNoOutcome += 1;
    }
    if (a.follow_up_date) p.followUpsSet += 1;
  }
  for (const pr of proposals) if (pr.created_by) person(pr.created_by).proposals += 1;
  return [...people.values()]
    .map(({ leads, ...p }) => ({ ...p, leadsWorked: leads.size }))
    .sort((a, b) => b.calls - a.calls);
}
