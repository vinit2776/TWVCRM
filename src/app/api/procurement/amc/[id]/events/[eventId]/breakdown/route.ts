import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient, createClient } from "@/lib/supabase/server";
import { notifyRoles } from "@/lib/notify-roles";
import { logAudit } from "@/lib/audit";
import { chainLockedResponse } from "@/lib/procurement/chain-lock";
import { canDecideCover, canRecordServiceReport } from "@/lib/procurement/amc-access";
import { breakdownState, canDecideNow, reportCoverError } from "@/lib/procurement/amc-breakdown";

const bodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("report"),
    attended_on: z.string().min(1, "Date the vendor attended is required"),
    work_done: z.string().trim().min(1, "Say what work was done"),
    parts_replaced: z.boolean(),
    report_file_url: z.string().url("Attach the vendor's job card or report"),
    cover_status: z.enum(["covered", "unsure", "not_covered"]),
    not_covered_reason: z.string().optional().nullable(),
  }),
  z.object({
    action: z.literal("decide"),
    cover_status: z.enum(["covered", "not_covered"]),
    not_covered_reason: z.string().optional().nullable(),
  }),
]);

/**
 * POST /api/procurement/amc/[id]/events/[eventId]/breakdown
 * "report": the vendor attended; record their job card and whether the AMC covers it.
 * "decide": settle a "not sure" (or, for admin/manager, change an earlier answer).
 * A breakdown never counts as a scheduled visit and never touches a cycle's service report.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; eventId: string }> }
) {
  const { id: poId, eventId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: dbUser } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!dbUser) return NextResponse.json({ error: "User not found" }, { status: 403 });

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const first = Object.values(parsed.error.flatten().fieldErrors).flat()[0];
    return NextResponse.json({ error: first ?? "Invalid request" }, { status: 400 });
  }
  const body = parsed.data;

  if (body.action === "report" ? !canRecordServiceReport(dbUser.role) : !canDecideCover(dbUser.role)) {
    return NextResponse.json({ error: "You can't do this on a breakdown" }, { status: 403 });
  }
  const coverError = reportCoverError({ cover_status: body.cover_status, not_covered_reason: body.not_covered_reason });
  if (coverError) return NextResponse.json({ error: coverError }, { status: 422 });

  const { data: ev } = await supabase
    .from("amc_service_events")
    .select("id, po_id, event_type, cover_status, voided_at, event_date")
    .eq("id", eventId)
    .eq("po_id", poId)
    .single();
  if (!ev) return NextResponse.json({ error: "Breakdown not found" }, { status: 404 });
  const state = breakdownState(ev);
  if (!state) return NextResponse.json({ error: "This is not a live breakdown" }, { status: 422 });

  const lockedChain = await chainLockedResponse(supabase, { poId });
  if (lockedChain) return lockedChain;

  let update: Record<string, unknown>;
  if (body.action === "report") {
    if (state !== "open") return NextResponse.json({ error: "The vendor's report is already in" }, { status: 409 });
    if (body.attended_on < ev.event_date) {
      return NextResponse.json({ error: "The vendor can't have attended before the breakdown was raised" }, { status: 422 });
    }
    update = {
      attended_on: body.attended_on,
      resolution_notes: body.work_done,
      parts_replaced: body.parts_replaced,
      report_file_url: body.report_file_url,
      cover_status: body.cover_status,
      not_covered_reason: body.cover_status === "not_covered" ? body.not_covered_reason!.trim() : null,
      ...(body.cover_status !== "unsure" && { cover_decided_by: dbUser.id, cover_decided_at: new Date().toISOString() }),
    };
  } else {
    if (!canDecideNow(state, dbUser.role)) {
      return NextResponse.json({ error: state === "open" ? "Wait for the vendor's report first" : "Only admin or manager can change a decision already made" }, { status: 403 });
    }
    update = {
      cover_status: body.cover_status,
      not_covered_reason: body.cover_status === "not_covered" ? body.not_covered_reason!.trim() : null,
      cover_decided_by: dbUser.id,
      cover_decided_at: new Date().toISOString(),
    };
  }

  const { error } = await supabase.from("amc_service_events").update(update).eq("id", eventId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  await logAudit(supabase, {
    entityType: "purchase_order",
    entityId: poId,
    action: "update",
    performedBy: dbUser.id,
    changes: { amc_breakdown_cover: { old: ev.cover_status ?? null, new: body.cover_status } },
  });

  // Tell the office admin when the next step is theirs. Best-effort: a failed push never undoes the save.
  const needsDecision = body.cover_status === "unsure";
  const needsBill = body.cover_status === "not_covered" && dbUser.role !== "office_admin";
  if (needsDecision || needsBill) {
    const { data: po } = await supabase.from("purchase_orders").select("po_number").eq("id", poId).single();
    notifyRoles(createAdminClient(), ["office_admin"], {
      title: needsDecision ? "Breakdown needs a cover decision" : "Breakdown needs a repair bill",
      body: `${po?.po_number ?? "AMC contract"}: ${needsDecision ? "decide whether the AMC covers it" : "not covered, upload the vendor's repair bill"}`,
      url: `/procurement/orders/${poId}`,
      tag: `amc-breakdown-${eventId}`,
    }).catch((err) => console.error("[push] breakdown notification failed:", err));
  }

  return NextResponse.json({ success: true });
}
