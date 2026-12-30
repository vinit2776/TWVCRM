import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { countsTowardVisits } from "@/lib/amc-lifecycle";
import { countedVisitsByAsset, combinedVisitsUsed } from "@/lib/procurement/amc-lines";

export interface ServiceEventInput {
  event_type: "breakdown" | "preventive" | "remote_support" | "annual_service";
  event_date: string;
  technician_name?: string;
  issue_description: string;
  resolution_notes?: string;
  next_scheduled_date?: string;
  report_file_url?: string;
  asset_id?: string | null;
}

export interface ServiceEventPo {
  amc_visits_covered: number | null;
  amc_visits_used: number | null;
  opening_visits: number | null;
  amc_start_date: string | null;
}

export type LogEventResult =
  | { ok: true; event: { id: string; event_number: number }; atLimit: boolean; visitsUsed: number; visitsCovered: number | null }
  | { ok: false; status: number; error: string };

/**
 * Records one service event on an AMC and keeps the contract's visit count in step. The caller
 * has already checked who may do it and that the contract can take events. Shared by the plain
 * visit form and the upload-a-report form, so both count visits the same way.
 */
export async function logServiceEvent(
  supabase: SupabaseClient,
  poId: string,
  po: ServiceEventPo,
  actorId: string,
  input: ServiceEventInput
): Promise<LogEventResult> {
  const visitsUsed = Number(po.amc_visits_used ?? 0);
  const visitsCovered = po.amc_visits_covered != null ? Number(po.amc_visits_covered) : null;

  // Only scheduled service (preventive, annual) uses up a covered visit; a
  // breakdown or remote call is unlimited, so it never trips the limit.
  const countsAsVisit = countsTowardVisits(input.event_type);

  // A combined PO covers several assets and visits are counted per asset, so a
  // visit on one must say which asset it was for (and it must be one of them).
  const { data: coveredLines } = await supabase
    .from("purchase_order_items")
    .select("linked_asset_id")
    .eq("po_id", poId)
    .not("linked_asset_id", "is", null);
  const poAssetIds = Array.from(new Set((coveredLines ?? []).map((l) => l.linked_asset_id as string)));
  const isMultiAsset = poAssetIds.length > 1;
  if (isMultiAsset) {
    if (!input.asset_id) {
      return { ok: false, status: 422, error: "Choose which asset this visit was for" };
    }
    if (!poAssetIds.includes(input.asset_id)) {
      return { ok: false, status: 422, error: "That asset is not covered by this contract" };
    }
  }

  // Warn if at/over limit (but don't block — physical work may still happen)
  let atLimit = countsAsVisit && visitsCovered !== null && visitsUsed >= visitsCovered;

  // Determine next event_number for this PO
  const { count: existingCount } = await supabase
    .from("amc_service_events")
    .select("*", { count: "exact", head: true })
    .eq("po_id", poId);

  const nextEventNumber = (existingCount ?? 0) + 1;

  // Insert event
  const { data: event, error: insertError } = await supabase
    .from("amc_service_events")
    .insert({
      po_id: poId,
      event_number: nextEventNumber,
      event_type: input.event_type,
      event_date: input.event_date,
      technician_name: input.technician_name ?? null,
      issue_description: input.issue_description,
      resolution_notes: input.resolution_notes ?? null,
      next_scheduled_date: input.next_scheduled_date ?? null,
      report_file_url: input.report_file_url || null,
      asset_id: input.asset_id || null,
      logged_by: actorId,
    })
    .select("id, event_number")
    .single();

  if (insertError) return { ok: false, status: 500, error: insertError.message };

  // Seed checklist from templates if the linked asset has a category
  if (input.asset_id) {
    try {
      const admin = createAdminClient();
      const { data: asset } = await admin
        .from("facility_assets")
        .select("category_id")
        .eq("id", input.asset_id)
        .single();

      if (asset?.category_id) {
        const { data: templates } = await admin
          .from("facility_checklist_templates")
          .select("label, sort_order")
          .eq("category_id", asset.category_id)
          .eq("is_active", true)
          .or(`event_type.is.null,event_type.eq.${input.event_type}`)
          .order("sort_order", { ascending: true });

        if (templates && templates.length > 0) {
          await admin.from("amc_event_checklist_items").insert(
            templates.map(t => ({
              event_id: event.id,
              label: t.label,
              checked: false,
              is_custom: false,
            }))
          );
        }
      }
    } catch {
      // Non-blocking — checklist seeding failure shouldn't block event creation
    }
  }

  // Increment visits_used on the PO — counted visit types only. On a combined PO the
  // figure is derived per asset instead (see combinedVisitsUsed).
  let newVisitsUsed = countsAsVisit ? visitsUsed + 1 : visitsUsed;
  if (isMultiAsset && countsAsVisit) {
    const { data: allEvents } = await supabase
      .from("amc_service_events")
      .select("asset_id, event_type, voided_at")
      .eq("po_id", poId);
    const perAsset = countedVisitsByAsset(allEvents ?? [], poAssetIds, Number(po.opening_visits ?? 0));
    newVisitsUsed = combinedVisitsUsed(perAsset);
    // The event is already inserted, so "before this visit" is one less for its asset.
    atLimit = visitsCovered !== null && (perAsset[input.asset_id as string] ?? 0) - 1 >= visitsCovered;
  }
  if (countsAsVisit) {
    const newAmcStatus = computeAmcStatus(
      po.amc_start_date,
      null,                  // end date check happens in list API; no field here
      visitsCovered,
      newVisitsUsed,
      new Date()
    );

    await supabase
      .from("purchase_orders")
      .update({
        amc_visits_used: newVisitsUsed,
        amc_status: newAmcStatus,
      })
      .eq("id", poId);
  }

  await logAudit(supabase, {
    entityType: "purchase_order",
    entityId: poId,
    action: "update",
    performedBy: actorId,
    changes: {
      amc_event_logged: { old: null, new: `Event #${nextEventNumber}: ${input.event_type}` },
      ...(countsAsVisit && { amc_visits_used: { old: visitsUsed, new: newVisitsUsed } }),
    },
  });
  return { ok: true, event, atLimit, visitsUsed: newVisitsUsed, visitsCovered };
}

function computeAmcStatus(
  startDate: string | null,
  endDate: string | null,
  visitsCovered: number | null,
  visitsUsed: number,
  today: Date
): string {
  if (!startDate) return "inactive";
  const start = new Date(startDate);
  if (today < start) return "inactive";
  if (endDate) {
    const end = new Date(endDate);
    if (today > end) return "expired";
    const daysLeft = Math.floor((end.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
    if (daysLeft <= 60) return "expiring";
  }
  if (visitsCovered !== null && visitsUsed >= visitsCovered) return "exhausted";
  return "active";
}
