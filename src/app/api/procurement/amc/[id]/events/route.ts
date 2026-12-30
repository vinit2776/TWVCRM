import { chainLockedResponse } from "@/lib/procurement/chain-lock";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { logServiceEvent } from "@/lib/procurement/amc-log-event";
import { z } from "zod";
import { loadRepairBills } from "@/lib/procurement/amc-repair-bill-server";

const createEventSchema = z.object({
  event_type: z.enum(["breakdown", "preventive", "remote_support", "annual_service"]),
  event_date: z.string().min(1, "Event date is required"),
  technician_name: z.string().optional(),
  issue_description: z.string().min(1, "Description is required"),
  resolution_notes: z.string().optional(),
  next_scheduled_date: z.string().optional(),
  report_file_url: z.string().url().optional().or(z.literal("")),
  asset_id: z.string().uuid().optional().nullable(),
});

/**
 * GET /api/procurement/amc/[id]/events
 * List all service events for an AMC PO
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: poId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  // Validate PO exists and is a service PO
  const { data: po } = await supabase
    .from("purchase_orders")
    .select("id, po_type, amc_visits_covered, amc_visits_used, amc_start_date, amc_end_date, amc_status")
    .eq("id", poId)
    .single();

  if (!po) return NextResponse.json({ error: "PO not found" }, { status: 404 });
  if (po.po_type !== "service") return NextResponse.json({ error: "Not a service PO" }, { status: 422 });

  const { data: events, error } = await supabase
    .from("amc_service_events")
    .select(`
      *,
      logger:users!amc_service_events_logged_by_fkey(id, full_name),
      confirmer:users!amc_service_events_confirmed_by_fkey(id, full_name),
      asset:facility_assets!amc_service_events_asset_id_fkey(id, name, asset_code),
      checklist:amc_event_checklist_items(id, checked)
    `)
    .eq("po_id", poId)
    .order("event_number", { ascending: false });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const repairBills = await loadRepairBills((events ?? []).filter((e) => e.event_type === "breakdown").map((e) => e.id));
  const withBills = (events ?? []).map((e) => (repairBills.has(e.id) ? { ...e, repair_bills: repairBills.get(e.id) } : e));

  return NextResponse.json({ data: withBills, po });
}

/**
 * POST /api/procurement/amc/[id]/events
 * Log a new service event — increments amc_visits_used for preventive / annual service only
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: poId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  // Fetch PO to validate and get visit counts
  const { data: po } = await supabase
    .from("purchase_orders")
    .select("id, po_type, status, amc_visits_covered, amc_visits_used, opening_visits, amc_start_date, amc_status, amc_terminated_at")
    .eq("id", poId)
    .single();

  if (!po) return NextResponse.json({ error: "PO not found" }, { status: 404 });
  if (po.po_type !== "service") return NextResponse.json({ error: "Not a service PO" }, { status: 422 });
  // Logging a visit rewrites amc_status below, which would silently undo a termination.
  if (po.amc_terminated_at) {
    return NextResponse.json({ error: "This AMC has been terminated, so visits can't be logged against it. Reinstate it first." }, { status: 422 });
  }
  // A cancelled contract is no longer being serviced under this PO. The screens hide the
  // button already; this stops the API logging against it directly.
  if (po.status === "cancelled") {
    return NextResponse.json({ error: "This purchase order is cancelled, so visits can't be logged against it" }, { status: 422 });
  }

  const lockedChain = await chainLockedResponse(supabase, { poId });
  if (lockedChain) return lockedChain;

  const body = await request.json();
  const parsed = createEventSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  const result = await logServiceEvent(supabase, poId, po, dbUser.id, parsed.data);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  const { event, atLimit, visitsUsed: newVisitsUsed, visitsCovered } = result;

  return NextResponse.json(
    {
      data: event,
      at_limit: atLimit,
      visits_used: newVisitsUsed,
      visits_covered: visitsCovered,
    },
    { status: 201 }
  );
}
