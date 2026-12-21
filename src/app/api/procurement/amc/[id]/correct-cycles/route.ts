import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { SERVICE_PO_BILLING_CYCLES } from "@/lib/constants";
import { CYCLE_ITEM_UNIT } from "@/lib/procurement/amc-billing";
import { canCorrectCycles, correctionBlocker, planCorrection } from "@/lib/procurement/amc-correct-cycles";

const schema = z.object({
  billing_cycle: z.enum(SERVICE_PO_BILLING_CYCLES),
  /** The visits the contract covers; null keeps "unlimited". Omit to leave it alone. */
  amc_visits_covered: z.number().int().positive().nullable().optional(),
  reason: z.string().trim().min(5, "Say why in a few words").max(500),
});

/**
 * POST /api/procurement/amc/[id]/correct-cycles
 * Re-splits an AMC's payment cycle (and optionally its visits) when nothing has been reported
 * against it yet. The contract total is kept; the cost per cycle is the total over the new
 * cycle count. Admin, manager and office admin.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: poId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });
  if (!canCorrectCycles(dbUser.role)) {
    return NextResponse.json({ error: "Only admin, manager and office admin can correct an AMC's cycles" }, { status: 403 });
  }

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
  const input = parsed.data;

  const { data: po } = await supabase
    .from("purchase_orders")
    .select(
      "id, po_type, status, billing_cycle, cycle_count, opening_cycles, unit_cost_per_cycle, total_ordered_amount, amc_start_date, amc_end_date, service_start_date, amc_visits_covered, amc_visits_used, amc_terminated_at"
    )
    .eq("id", poId)
    .maybeSingle();
  if (!po || po.po_type !== "service" || !po.billing_cycle) {
    return NextResponse.json({ error: "This is not a service contract with payment cycles" }, { status: 404 });
  }

  const [{ count: reportCount }, { count: billCount }, { count: visitReportCount }, { data: lines }] = await Promise.all([
    supabase.from("po_service_reports").select("id", { count: "exact", head: true }).eq("po_id", poId),
    supabase.from("vendor_bills").select("id", { count: "exact", head: true }).eq("po_id", poId).neq("approval_status", "withdrawn"),
    supabase
      .from("amc_service_events")
      .select("id", { count: "exact", head: true })
      .eq("po_id", poId)
      .in("event_type", ["preventive", "annual_service"])
      .not("report_file_url", "is", null)
      .is("voided_at", null),
    supabase.from("purchase_order_items").select("id, quantity_ordered, unit_price, total_amount, unit").eq("po_id", poId),
  ]);

  const newVisits = input.amc_visits_covered === undefined ? undefined : input.amc_visits_covered;
  const blocker = correctionBlocker({
    terminated: !!po.amc_terminated_at,
    poStatus: po.status,
    openingCycles: Number(po.opening_cycles ?? 0),
    serviceReports: reportCount ?? 0,
    bills: billCount ?? 0,
    visitReports: visitReportCount ?? 0,
    visitsUsed: Number(po.amc_visits_used ?? 0),
    newVisits: newVisits ?? null,
  });
  if (blocker) return NextResponse.json({ error: blocker }, { status: 422 });
  if (!lines?.length) return NextResponse.json({ error: "This contract has no lines to re-split" }, { status: 422 });

  const start = po.amc_start_date ?? po.service_start_date;
  const plan = planCorrection({ start, end: po.amc_end_date, cycle: input.billing_cycle, total: Number(po.total_ordered_amount) });
  if (!plan.ok) return NextResponse.json({ error: plan.error }, { status: 422 });

  // Each line keeps its total and is split on its own, so every line must divide evenly.
  const newUnit = CYCLE_ITEM_UNIT[input.billing_cycle];
  const newLines = lines.map((l) => ({ id: l.id as string, total: Number(l.total_amount), old: l }));
  for (const l of newLines) {
    if (Math.round(l.total * 100) % plan.count !== 0) {
      return NextResponse.json(
        { error: `One of the contract's lines (₹${l.total.toLocaleString("en-IN")}) does not split evenly into ${plan.count} cycles. Pick another payment cycle.` },
        { status: 422 }
      );
    }
  }

  const unchanged =
    po.billing_cycle === input.billing_cycle && (newVisits === undefined || newVisits === (po.amc_visits_covered ?? null));
  if (unchanged) return NextResponse.json({ error: "Nothing to change: the payment cycle and visits are already like that." }, { status: 422 });

  // Lines first, then the contract; if the contract fails the lines go back as they were.
  for (const l of newLines) {
    const { error } = await supabase
      .from("purchase_order_items")
      .update({ quantity_ordered: plan.count, unit: newUnit, unit_price: Math.round((l.total / plan.count) * 100) / 100 })
      .eq("id", l.id);
    if (error) {
      await restoreLines(supabase, newLines);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
  }
  // The conditions guard against two people correcting the same contract at once.
  const { data: updated, error: poError } = await supabase
    .from("purchase_orders")
    .update({
      billing_cycle: input.billing_cycle,
      cycle_count: plan.count,
      unit_cost_per_cycle: plan.perCycle,
      ...(newVisits !== undefined ? { amc_visits_covered: newVisits } : {}),
    })
    .eq("id", poId)
    .eq("billing_cycle", po.billing_cycle)
    .eq("cycle_count", po.cycle_count)
    .select("id")
    .maybeSingle();
  if (poError || !updated) {
    await restoreLines(supabase, newLines);
    return NextResponse.json(
      { error: poError?.message ?? "Someone else changed this contract at the same time. Reload and try again." },
      { status: poError ? 500 : 409 }
    );
  }

  await logAudit(supabase, {
    entityType: "purchase_order",
    entityId: poId,
    action: "update",
    performedBy: dbUser.id,
    changes: {
      billing_cycle: { old: po.billing_cycle, new: input.billing_cycle },
      cycle_count: { old: po.cycle_count, new: plan.count },
      unit_cost_per_cycle: { old: po.unit_cost_per_cycle, new: plan.perCycle },
      ...(newVisits !== undefined ? { amc_visits_covered: { old: po.amc_visits_covered, new: newVisits } } : {}),
      cycles_corrected_reason: { old: null, new: input.reason },
    },
  });

  return NextResponse.json({ data: { billing_cycle: input.billing_cycle, cycle_count: plan.count, unit_cost_per_cycle: plan.perCycle } });
}

async function restoreLines(
  supabase: Awaited<ReturnType<typeof createClient>>,
  lines: Array<{ id: string; old: { quantity_ordered: unknown; unit_price: unknown; unit: unknown } }>
) {
  for (const l of lines) {
    await supabase
      .from("purchase_order_items")
      .update({ quantity_ordered: l.old.quantity_ordered, unit_price: l.old.unit_price, unit: l.old.unit })
      .eq("id", l.id);
  }
}
