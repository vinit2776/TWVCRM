import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { requireRole } from "@/lib/booking-aggregator-auth";
import { BOOKING_AGGREGATOR_MANAGE_ROLES } from "@/lib/aggregator-booking";
import { bookingAggregatorSchema } from "@/lib/validations";
import { logAudit } from "@/lib/audit";

/** GET: the list. `?active=1` for the booking form. */
export async function GET(req: NextRequest) {
  const auth = await requireRole();
  if ("response" in auth) return auth.response;
  let query = auth.supabase.from("booking_aggregators").select("*").order("name");
  if (req.nextUrl.searchParams.get("active") === "1") query = query.eq("is_active", true);
  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ data: data ?? [] });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(BOOKING_AGGREGATOR_MANAGE_ROLES);
  if ("response" in auth) return auth.response;
  const parsed = bookingAggregatorSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("booking_aggregators")
    .insert({ ...parsed.data, created_by: auth.user.id })
    .select("*")
    .single();
  if (error) {
    const duplicate = error.code === "23505";
    return NextResponse.json({ error: duplicate ? "A booking aggregator with this name already exists" : error.message }, { status: duplicate ? 409 : 500 });
  }
  void logAudit(admin, { entityType: "booking_aggregator", entityId: data.id, action: "create", performedBy: auth.user.id, changes: { record: { old: null, new: data } } });
  return NextResponse.json({ data }, { status: 201 });
}
