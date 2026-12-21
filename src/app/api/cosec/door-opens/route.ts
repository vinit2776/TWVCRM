import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { canReadDoorLog } from "@/lib/door-open";

/**
 * GET /api/cosec/door-opens?location_id=&device_id=&result=&limit=
 * The log of door opens from the CRM, newest first.
 */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();
  const { data: me } = await admin.from("users").select("role, is_active").eq("auth_id", user.id).single();
  if (!me || !me.is_active || !canReadDoorLog(me.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const sp = new URL(request.url).searchParams;
  const limit = Math.min(Math.max(parseInt(sp.get("limit") ?? "200", 10) || 200, 1), 500);

  let query = admin.from("door_open_log").select("*").order("created_at", { ascending: false }).limit(limit);
  const locationId = sp.get("location_id");
  const deviceId = sp.get("device_id");
  const result = sp.get("result");
  if (locationId) query = query.eq("location_id", locationId);
  if (deviceId) query = query.eq("device_id", deviceId);
  if (result === "opened" || result === "failed") query = query.eq("result", result);

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ data });
}
