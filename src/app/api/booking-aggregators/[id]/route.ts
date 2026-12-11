import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/booking-aggregator-auth";
import { BOOKING_AGGREGATOR_MANAGE_ROLES } from "@/lib/aggregator-booking";
import { bookingAggregatorSchema } from "@/lib/validations";
import { logAudit } from "@/lib/audit";

/** PATCH: edit or deactivate. The whole record is sent, as the form holds it. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireRole(BOOKING_AGGREGATOR_MANAGE_ROLES);
  if ("response" in auth) return auth.response;
  const parsed = bookingAggregatorSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

  const admin = createAdminClient();
  const { data: before } = await admin.from("booking_aggregators").select("*").eq("id", id).maybeSingle();
  if (!before) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { data, error } = await admin
    .from("booking_aggregators")
    .update({ ...parsed.data, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .single();
  if (error) {
    const duplicate = error.code === "23505";
    return NextResponse.json({ error: duplicate ? "A booking aggregator with this name already exists" : error.message }, { status: duplicate ? 409 : 500 });
  }
  void logAudit(admin, { entityType: "booking_aggregator", entityId: id, action: "update", performedBy: auth.user.id, changes: { record: { old: before, new: data } } });
  return NextResponse.json({ data });
}
