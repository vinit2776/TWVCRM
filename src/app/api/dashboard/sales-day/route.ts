import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { fetchAllPages, fetchInChunks } from "@/lib/customer-value/query-helpers";
import { istDayKey } from "@/lib/lead-days";
import {
  buildSalesDayRows,
  countBuckets,
  stillWaiting,
  workByPerson,
  type SalesDayActivity,
  type SalesDayEnquiry,
  type SalesDayLead,
  type SalesDayTouch,
  type WorkActivity,
} from "@/lib/sales-day";

export const maxDuration = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
/** How far back the "still waiting" list looks. */
const WAITING_DAYS = 30;

const LEAD_SELECT = "id, first_name, last_name, company, source, status, junk_reason, archived_at, created_at";

type LeadRow = Omit<SalesDayLead, "name"> & {
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  archived_at: string | null;
};

/**
 * GET /api/dashboard/sales-day?date=yyyy-MM-dd
 * Every lead that came in on an IST day (acted upon / not acted upon / junk), what is still
 * waiting from the 30 days before it, and what each person did that day. Read-only, admin only.
 * Buckets and follow-up status show the position now, not as it stood that evening.
 * Always all locations: most leads carry none, so a location filter would hide them.
 */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: me } = await supabase.from("users").select("role").eq("auth_id", user.id).single();
  if (me?.role !== "admin") return NextResponse.json({ error: "Admin access required" }, { status: 403 });

  const sp = request.nextUrl.searchParams;
  const today = istDayKey(new Date());
  const date = sp.get("date") || today;
  const startMs = Date.parse(`${date}T00:00:00+05:30`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(startMs) || date > today) {
    return NextResponse.json({ error: "date must be a yyyy-MM-dd day, not in the future" }, { status: 400 });
  }
  const dayStart = new Date(startMs).toISOString();
  const dayEnd = new Date(startMs + DAY_MS).toISOString();
  const windowStart = new Date(startMs - WAITING_DAYS * DAY_MS).toISOString();
  const from = istDayKey(windowStart);

  try {
    const admin = await createAdminClient();

    const [newLeads, enquiries] = await Promise.all([
      fetchAllPages<LeadRow>("leads", (a, b) =>
        admin.from("leads").select(LEAD_SELECT).gte("created_at", windowStart).lt("created_at", dayEnd).order("id").range(a, b)),
      fetchAllPages<SalesDayEnquiry>("lead_enquiries", (a, b) =>
        admin
          .from("lead_enquiries")
          .select("id, lead_id, source, received_at, resolved_by, resolution_outcome")
          .not("lead_id", "is", null)
          .gte("received_at", windowStart)
          .lt("received_at", dayEnd)
          .order("id")
          .range(a, b)),
    ]);

    const have = new Set(newLeads.map((l) => l.id));
    const olderLeads = await fetchInChunks<LeadRow>(
      "older leads",
      enquiries.map((e) => e.lead_id).filter((id) => !have.has(id)),
      (ids, a, b) => admin.from("leads").select(LEAD_SELECT).in("id", ids).order("id").range(a, b),
    );
    const leadRows = [...newLeads, ...olderLeads];
    const leadIds = leadRows.map((l) => l.id);
    const enquiryLead = new Map(enquiries.map((e) => [e.id, e.lead_id]));

    const countOnDay = (column: "follow_up_date" | "meeting_start_at") =>
      admin.from("activities").select("id", { count: "exact", head: true }).gte(column, dayStart).lt(column, dayEnd);

    const [activities, proposals, bookings, updates, workRows, dayProposals, due, dueDone, tours, users] = await Promise.all([
      fetchInChunks<SalesDayActivity>("activities", leadIds, (ids, a, b) =>
        admin.from("activities").select("lead_id, type, subject, call_outcome, created_at, created_by").in("lead_id", ids).order("id").range(a, b)),
      fetchInChunks<{ lead_id: string; proposal_number: string; created_at: string; created_by: string | null }>(
        "proposals", leadIds, (ids, a, b) =>
          admin.from("proposals").select("lead_id, proposal_number, created_at, created_by").in("lead_id", ids).order("id").range(a, b)),
      fetchInChunks<{ lead_id: string; created_at: string }>("bookings", leadIds, (ids, a, b) =>
        admin.from("bookings").select("lead_id, created_at").in("lead_id", ids).order("id").range(a, b)),
      fetchInChunks<{ enquiry_id: string; created_at: string }>("enquiry_updates", [...enquiryLead.keys()], (ids, a, b) =>
        admin.from("enquiry_updates").select("enquiry_id, created_at").in("enquiry_id", ids).order("id").range(a, b)),
      fetchAllPages<WorkActivity>("day activities", (a, b) =>
        admin
          .from("activities")
          .select("lead_id, type, subject, call_outcome, created_at, created_by, follow_up_date, meeting_start_at, tour_outcome")
          .gte("created_at", dayStart)
          .lt("created_at", dayEnd)
          .order("id")
          .range(a, b)),
      fetchAllPages<{ created_by: string | null }>("day proposals", (a, b) =>
        admin.from("proposals").select("created_by").gte("created_at", dayStart).lt("created_at", dayEnd).order("id").range(a, b)),
      countOnDay("follow_up_date"),
      countOnDay("follow_up_date").eq("is_follow_up_done", true),
      countOnDay("meeting_start_at").eq("type", "tour").eq("tour_outcome", "came"),
      admin.from("users").select("id, full_name"),
    ]);
    const countError = due.error ?? dueDone.error ?? tours.error ?? users.error;
    if (countError) throw new Error(countError.message);

    const leads: SalesDayLead[] = leadRows.map((l) => ({
      ...l,
      name: l.company || [l.first_name, l.last_name].filter(Boolean).join(" ") || "Unnamed lead",
    }));
    const touches: SalesDayTouch[] = [
      ...proposals.filter((p) => p.created_by).map((p) => ({ lead_id: p.lead_id, at: p.created_at, label: `Proposal ${p.proposal_number} made` })),
      // A walk-in who books a room has been dealt with, as on the Leads list.
      ...bookings.map((bk) => ({ lead_id: bk.lead_id, at: bk.created_at, label: "Room booking" })),
      ...updates.map((u) => ({ lead_id: enquiryLead.get(u.enquiry_id)!, at: u.created_at, label: "Enquiry update" })),
    ];
    const all = buildSalesDayRows(
      { leads, enquiries, activities, touches },
      from,
      date,
    );

    const archived = new Set(leadRows.filter((l) => l.archived_at).map((l) => l.id));
    const rows = all.filter((r) => istDayKey(r.cameInAt) === date);
    const waiting = stillWaiting(all.filter((r) => istDayKey(r.cameInAt) < date && !archived.has(r.leadId)), leads);
    const names = new Map((users.data ?? []).map((u) => [u.id as string, u.full_name as string]));

    return NextResponse.json({
      data: {
        date,
        today,
        counts: countBuckets(rows),
        rows,
        waiting,
        waitingDays: WAITING_DAYS,
        work: {
          people: workByPerson(workRows, dayProposals)
            .map((p) => ({ ...p, name: names.get(p.userId) ?? "Unknown" })),
          followUpsDue: due.count ?? 0,
          followUpsDone: dueDone.count ?? 0,
          toursHeld: tours.count ?? 0,
        },
      },
    });
  } catch (err) {
    console.error("[dashboard/sales-day]", err instanceof Error ? err.message : "unknown");
    return NextResponse.json({ error: "Could not load the day's leads" }, { status: 500 });
  }
}
