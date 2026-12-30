import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logAudit } from "@/lib/audit";
import { chainLockedResponse } from "@/lib/procurement/chain-lock";
import { logServiceEvent } from "@/lib/procurement/amc-log-event";
import { serviceDateProblem } from "@/lib/procurement/service-report-period";
import { cycleOfDate } from "@/lib/procurement/amc-visit-reports";

export interface VisitReportInput {
  event_date: string;
  report_file_url: string;
  asset_id?: string | null;
  technician_name?: string | null;
  notes?: string | null;
}

export interface VisitReportData {
  event_id: string;
  cycle: number;
  /** True when this upload opened the cycle's invoice; false when it was already open. */
  unlocked_now: boolean;
  unlocked: boolean;
  report_id: string | null;
  at_limit: boolean;
}

/**
 * Records a visit with its report and, if the payment cycle has none yet, files the
 * cycle report that unlocks its invoice. The caller has checked who may do this. Shared by the
 * upload form and by accepting a vendor's QR upload, so both behave the same.
 */
export async function recordVisitReport(
  supabase: SupabaseClient,
  actorId: string,
  poId: string,
  input: VisitReportInput
): Promise<{ data: VisitReportData } | { response: NextResponse }> {
  const { data: po } = await supabase
    .from("purchase_orders")
    .select("id, po_type, status, amc_visits_covered, amc_visits_used, opening_visits, amc_start_date, amc_end_date, service_start_date, billing_cycle, unit_cost_per_cycle, cycle_split_after, previous_billing_cycle, previous_unit_cost_per_cycle, cycle_count, opening_cycles, amc_terminated_at")
    .eq("id", poId)
    .single();
  if (!po) return { response: NextResponse.json({ error: "PO not found" }, { status: 404 }) };
  if (po.po_type !== "service") return { response: NextResponse.json({ error: "Not a service PO" }, { status: 422 }) };
  if (po.status === "cancelled") {
    return { response: NextResponse.json({ error: "This purchase order is cancelled, so reports can't be added to it" }, { status: 422 }) };
  }
  if (po.amc_terminated_at) {
    return { response: NextResponse.json({ error: "This AMC has been terminated, so service reports can't be added to it" }, { status: 422 }) };
  }
  const locked = await chainLockedResponse(supabase, { poId });
  if (locked) return { response: locked };

  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const dateProblem = serviceDateProblem(input.event_date, today);
  if (dateProblem) return { response: NextResponse.json({ error: dateProblem }, { status: 422 }) };

  const cycle = cycleOfDate(po, input.event_date);
  if (!cycle) {
    return { response: NextResponse.json({ error: "That visit date is outside this contract's dates. Check the date." }, { status: 422 }) };
  }

  const logged = await logServiceEvent(supabase, poId, po, actorId, {
    event_type: "preventive",
    event_date: input.event_date,
    technician_name: input.technician_name ?? undefined,
    issue_description: "Scheduled service visit",
    resolution_notes: input.notes ?? undefined,
    report_file_url: input.report_file_url,
    asset_id: input.asset_id ?? null,
  });
  if (!logged.ok) return { response: NextResponse.json({ error: logged.error }, { status: logged.status }) };

  // The visit just logged carries a report file, so the cycle's invoice unlocks now if it has not already.
  const { data: existing } = await supabase.from("po_service_reports").select("id").eq("po_id", poId).eq("cycle_number", cycle.n).maybeSingle();

  let reportId: string | null = existing?.id ?? null;
  let unlockedNow = false;
  if (!reportId) {
    const { data: created, error } = await supabase
      .from("po_service_reports")
      .insert({
        po_id: poId,
        cycle_number: cycle.n,
        service_date: input.event_date,
        period_from: cycle.from,
        period_to: cycle.to,
        report_file_url: input.report_file_url,
        notes: input.notes ?? null,
        recorded_by: actorId,
      })
      .select("id")
      .single();
    if (error) {
      // Two uploads finishing together: the other one filed it first.
      const { data: raced } = await supabase.from("po_service_reports").select("id").eq("po_id", poId).eq("cycle_number", cycle.n).maybeSingle();
      if (!raced) return { response: NextResponse.json({ error: "The visit was recorded, but the cycle report could not be filed. Try Record service report on the contract." }, { status: 500 }) };
      reportId = raced.id;
    } else {
      reportId = created.id;
      unlockedNow = true;
    }
  }

  if (reportId) {
    await supabase
      .from("amc_service_events")
      .update({ service_report_id: reportId })
      .eq("po_id", poId)
      .is("service_report_id", null)
      .is("voided_at", null)
      .not("report_file_url", "is", null)
      .in("event_type", ["preventive", "annual_service"])
      .gte("event_date", cycle.from)
      .lte("event_date", cycle.to);
  }

  await logAudit(supabase, {
    entityType: "purchase_order",
    entityId: poId,
    action: "update",
    performedBy: actorId,
    changes: {
      visit_report_added: { old: null, new: `Cycle ${cycle.n}: visit on ${input.event_date}` },
      ...(unlockedNow && { service_report_added: { old: null, new: `Cycle ${cycle.n}` } }),
    },
  });

  return {
    data: {
      event_id: logged.event.id,
      cycle: cycle.n,
      unlocked_now: unlockedNow,
      unlocked: !!reportId,
      report_id: reportId,
      at_limit: logged.atLimit,
    },
  };
}
