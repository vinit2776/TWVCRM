import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { SERVICE_PO_BILLING_CYCLES } from "@/lib/constants";
import { CYCLE_ITEM_UNIT } from "@/lib/procurement/amc-billing";
import { canCorrectCycles, correctionBlocker, planAnyCorrection, touchedCycles } from "@/lib/procurement/amc-correct-cycles";
import { isSplit, poSchedule } from "@/lib/procurement/amc-schedule";

const schema = z.object({
  billing_cycle: z.enum(SERVICE_PO_BILLING_CYCLES),
  /** Cycles that stay as they are before the new payment cycle starts. Required once anything is filed. */
  keep: z.number().int().min(1).max(120).nullable().optional(),
  /** The visits the contract covers; null keeps "unlimited". Omit to leave it alone. */
  amc_visits_covered: z.number().int().positive().nullable().optional(),
  reason: z.string().trim().min(5, "Say why in a few words").max(500),
});

/**
 * POST /api/procurement/amc/[id]/correct-cycles
 * Corrects an AMC's payment cycle (and optionally its visits). A contract with nothing filed is
 * re-split whole. Otherwise every cycle with a report, a visit report, an invoice or an opening
 * entry stays as it is, and the rest is re-split from `keep` cycles in. The contract total is kept.
 * Admin, manager and office admin.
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
      "id, po_type, status, billing_cycle, cycle_count, opening_cycles, unit_cost_per_cycle, cycle_split_after, previous_billing_cycle, previous_unit_cost_per_cycle, total_ordered_amount, amc_start_date, amc_end_date, service_start_date, amc_visits_covered, amc_visits_used, amc_terminated_at"
    )
    .eq("id", poId)
    .maybeSingle();
  if (!po || po.po_type !== "service" || !po.billing_cycle) {
    return NextResponse.json({ error: "This is not a service contract with payment cycles" }, { status: 404 });
  }

  const [{ data: reports }, { count: billCount }, { data: lines }] = await Promise.all([
    supabase.from("po_service_reports").select("cycle_number").eq("po_id", poId),
    supabase.from("vendor_bills").select("id", { count: "exact", head: true }).eq("po_id", poId).neq("approval_status", "withdrawn"),
    supabase.from("purchase_order_items").select("id, quantity_ordered, unit_price, total_amount, unit").eq("po_id", poId),
  ]);

  const opening = Number(po.opening_cycles ?? 0);
  const touched = touchedCycles(opening, (reports ?? []).map((r) => Number(r.cycle_number)));
  const newVisits = input.amc_visits_covered === undefined ? undefined : input.amc_visits_covered;
  const blocker = correctionBlocker({
    terminated: !!po.amc_terminated_at,
    poStatus: po.status,
    touched,
    totalCycles: poSchedule(po).length,
    splitAfter: isSplit(po) ? Number(po.cycle_split_after) : null,
    bills: billCount ?? 0,
    visitsUsed: Number(po.amc_visits_used ?? 0),
    newVisits: newVisits ?? null,
  });
  if (blocker) return NextResponse.json({ error: blocker }, { status: 422 });
  if (!lines?.length) return NextResponse.json({ error: "This contract has no lines to re-split" }, { status: 422 });

  const result = planAnyCorrection(po, { cycle: input.billing_cycle, touched, keep: input.keep ?? null });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 422 });
  const plan = result.plan;

  const unchanged =
    (plan.mode === "whole"
      ? po.billing_cycle === input.billing_cycle && !isSplit(po)
      : po.billing_cycle === input.billing_cycle && (!isSplit(po) || Number(po.cycle_split_after) === plan.keep)) &&
    (newVisits === undefined || newVisits === (po.amc_visits_covered ?? null));
  if (unchanged) return NextResponse.json({ error: "Nothing to change: the payment cycle and visits are already like that." }, { status: 422 });

  // A whole-contract re-split puts every line on the new cycle. A contract with two kinds of cycle
  // cannot be said as quantity x price, so each line becomes one line for its whole amount.
  const total = (n: unknown) => Math.round(Number(n) * 100);
  const newLines = lines.map((l) => ({ id: l.id as string, total: Number(l.total_amount), old: l }));
  let lineUpdate: (l: (typeof newLines)[number]) => { quantity_ordered: number; unit: string; unit_price: number };
  if (plan.mode === "whole") {
    for (const l of newLines) {
      if (total(l.total) % plan.newCount !== 0) {
        return NextResponse.json(
          { error: `One of the contract's lines (₹${l.total.toLocaleString("en-IN")}) does not split evenly into ${plan.newCount} cycles. Pick another payment cycle.` },
          { status: 422 }
        );
      }
    }
    lineUpdate = (l) => ({ quantity_ordered: plan.newCount, unit: CYCLE_ITEM_UNIT[input.billing_cycle], unit_price: Math.round((l.total / plan.newCount) * 100) / 100 });
  } else if (plan.keptCycle === input.billing_cycle) {
    // Back to the contract's original cycle: it is one cycle again, so the lines say quantity x price again.
    const billed = plan.keep + plan.newCount - opening;
    lineUpdate = (l) =>
      total(l.total) % billed === 0
        ? { quantity_ordered: billed, unit: CYCLE_ITEM_UNIT[input.billing_cycle], unit_price: Math.round((l.total / billed) * 100) / 100 }
        : { quantity_ordered: 1, unit: "lumpsum", unit_price: l.total };
  } else {
    lineUpdate = (l) => ({ quantity_ordered: 1, unit: "lumpsum", unit_price: l.total });
  }

  // Lines first, then the contract; if the contract fails the lines go back as they were.
  for (const l of newLines) {
    const { error } = await supabase.from("purchase_order_items").update(lineUpdate(l)).eq("id", l.id);
    if (error) {
      await restoreLines(supabase, newLines);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
  }
  const cycleCount = plan.mode === "whole" ? plan.newCount : plan.keep + plan.newCount - opening;
  const split =
    plan.mode === "whole" || plan.keptCycle === input.billing_cycle
      ? { cycle_split_after: null, previous_billing_cycle: null, previous_unit_cost_per_cycle: null }
      : { cycle_split_after: plan.keep, previous_billing_cycle: plan.keptCycle, previous_unit_cost_per_cycle: plan.keptCost };
  // The conditions guard against two people correcting the same contract at once.
  const { data: updated, error: poError } = await supabase
    .from("purchase_orders")
    .update({
      billing_cycle: input.billing_cycle,
      cycle_count: cycleCount,
      unit_cost_per_cycle: plan.newCost,
      ...split,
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
      cycle_count: { old: po.cycle_count, new: cycleCount },
      unit_cost_per_cycle: { old: po.unit_cost_per_cycle, new: plan.newCost },
      cycle_split_after: { old: po.cycle_split_after ?? null, new: split.cycle_split_after },
      previous_billing_cycle: { old: po.previous_billing_cycle ?? null, new: split.previous_billing_cycle },
      previous_unit_cost_per_cycle: { old: po.previous_unit_cost_per_cycle ?? null, new: split.previous_unit_cost_per_cycle },
      ...(newVisits !== undefined ? { amc_visits_covered: { old: po.amc_visits_covered, new: newVisits } } : {}),
      cycles_corrected_reason: { old: null, new: input.reason },
    },
  });

  return NextResponse.json({
    data: { billing_cycle: input.billing_cycle, cycle_count: cycleCount, unit_cost_per_cycle: plan.newCost, keep: plan.keep, new_cycles: plan.newCount },
  });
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
