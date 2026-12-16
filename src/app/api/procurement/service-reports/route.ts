import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { z } from "zod";
import { cycleSpan, serviceDateProblem } from "@/lib/procurement/service-report-period";
import { canRecordServiceReport } from "@/lib/procurement/amc-access";
import { unlockProgress, visitReportsInCycle, visitsRequiredPerCycle } from "@/lib/procurement/amc-visit-reports";

// Who may unlock a cycle's invoice before all its visit reports are in.
const UNLOCK_OVERRIDE_ROLES = ["admin", "manager"];

const createSchema = z.object({
  po_id: z.string().uuid(),
  cycle_number: z.number().int().positive(),
  // The day the visit happened. The cycle's own dates are filled in from the cycle number.
  service_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Service date is required"),
  report_file_url: z.string().url().nullish(),
  notes: z.string().nullish(),
  // Only for a cycle whose visit reports are not all in: why the invoice may be unlocked anyway.
  override_reason: z.string().trim().min(5, "Say why in a few words").max(500).nullish(),
});

export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const poId = searchParams.get("po_id");
  if (!poId) return NextResponse.json({ error: "po_id is required" }, { status: 400 });

  const { data, error } = await supabase
    .from("po_service_reports")
    .select("*, recorder:users!po_service_reports_recorded_by_fkey(id, full_name)")
    .eq("po_id", poId)
    .order("cycle_number", { ascending: true });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ data });
}

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });
  if (!canRecordServiceReport(dbUser.role)) {
    return NextResponse.json({ error: "Your role can't record service reports" }, { status: 403 });
  }

  const body = await request.json();
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  }

  // Validate PO exists and is a service PO
  const { data: po } = await supabase
    .from("purchase_orders")
    .select("id, po_type, status, amc_start_date, amc_end_date, service_start_date, billing_cycle, amc_terminated_at, amc_visits_covered, cycle_count, opening_cycles")
    .eq("id", parsed.data.po_id)
    .single();

  if (!po) return NextResponse.json({ error: "Purchase order not found" }, { status: 404 });
  if (po.po_type !== "service") {
    return NextResponse.json({ error: "Service reports can only be added to service purchase orders" }, { status: 422 });
  }
  if (["cancelled"].includes(po.status)) {
    return NextResponse.json({ error: "Cannot add a service report to a cancelled order" }, { status: 422 });
  }

  if (po.amc_terminated_at) {
    return NextResponse.json({ error: "This AMC has been terminated, so service reports can't be added to it" }, { status: 422 });
  }

  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const dateProblem = serviceDateProblem(parsed.data.service_date, today);
  if (dateProblem) return NextResponse.json({ error: dateProblem }, { status: 422 });
  // period_from / period_to are the billing cycle the report belongs to; without cycle dates they fall back to the visit day.
  const span = cycleSpan(po, parsed.data.cycle_number) ?? { from: parsed.data.service_date, to: parsed.data.service_date };

  // A cycle with several visits unlocks when each has its report. Anyone else uploading here is
  // sent to the visit form; an admin or manager may unlock early, with a reason on record.
  let overrideReason: string | null = null;
  const required = visitsRequiredPerCycle(po.amc_visits_covered, (po.cycle_count ?? 0) + (po.opening_cycles ?? 0));
  if (required > 1) {
    const [{ data: events }, { data: lines }] = await Promise.all([
      supabase.from("amc_service_events").select("asset_id, event_type, event_date, report_file_url, voided_at").eq("po_id", parsed.data.po_id),
      supabase.from("purchase_order_items").select("linked_asset_id").eq("po_id", parsed.data.po_id).not("linked_asset_id", "is", null),
    ]);
    const assetIds = Array.from(new Set((lines ?? []).map((l) => l.linked_asset_id as string)));
    const progress = unlockProgress(required, visitReportsInCycle(events ?? [], span, assetIds));
    if (!progress.met) {
      if (!parsed.data.override_reason) {
        return NextResponse.json(
          {
            code: "visit_reports_missing",
            required: progress.required,
            have: progress.have,
            can_override: UNLOCK_OVERRIDE_ROLES.includes(dbUser.role),
            error: `This cycle needs ${progress.required} visit reports and ${progress.have} ${progress.have === 1 ? "is" : "are"} in. Upload each visit's report to unlock the invoice.`,
          },
          { status: 422 }
        );
      }
      if (!UNLOCK_OVERRIDE_ROLES.includes(dbUser.role)) {
        return NextResponse.json({ error: "Only an admin or manager can unlock the invoice before every visit report is in" }, { status: 403 });
      }
      overrideReason = parsed.data.override_reason;
    }
  }

  // Check for duplicate cycle number
  const { count: dupCount } = await supabase
    .from("po_service_reports")
    .select("*", { count: "exact", head: true })
    .eq("po_id", parsed.data.po_id)
    .eq("cycle_number", parsed.data.cycle_number);

  if (dupCount && dupCount > 0) {
    return NextResponse.json({ error: `A service report for cycle ${parsed.data.cycle_number} already exists` }, { status: 422 });
  }

  const { data: report, error } = await supabase
    .from("po_service_reports")
    .insert({
      po_id: parsed.data.po_id,
      cycle_number: parsed.data.cycle_number,
      service_date: parsed.data.service_date,
      period_from: span.from,
      period_to: span.to,
      report_file_url: parsed.data.report_file_url ?? null,
      notes: parsed.data.notes ?? null,
      // Only sent when used, so the route keeps working before the column exists.
      ...(overrideReason && { unlock_override_reason: overrideReason }),
      recorded_by: dbUser.id,
    })
    .select("id, cycle_number")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  await logAudit(supabase, {
    entityType: "purchase_order",
    entityId: parsed.data.po_id,
    action: "update",
    performedBy: dbUser.id,
    changes: {
      service_report_added: { old: null, new: `Cycle ${report.cycle_number}` },
      ...(overrideReason && { unlock_override_reason: { old: null, new: overrideReason } }),
    },
  });

  return NextResponse.json({ data: report }, { status: 201 });
}
