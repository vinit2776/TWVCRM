import { NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { isGrantedRole, opensAllLocations } from "@/lib/door-open";
import { doorState } from "@/lib/door-health";

/**
 * GET /api/cosec/openable-doors
 * The doors the signed-in person may open from the CRM, grouped by location in the UI.
 * Empty for anyone who has no door-opening access, which also hides the top-bar button.
 */
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();
  const { data: me } = await admin.from("users").select("id, role, is_active").eq("auth_id", user.id).single();
  if (!me || !me.is_active) return NextResponse.json({ doors: [] });

  let locationFilter: string[] | null = null;
  if (isGrantedRole(me.role)) {
    const { data: grants } = await admin.from("door_open_grants").select("location_id").eq("user_id", me.id);
    locationFilter = (grants ?? []).map((g) => g.location_id as string);
    if (locationFilter.length === 0) return NextResponse.json({ doors: [] });
  } else if (!opensAllLocations(me.role)) {
    return NextResponse.json({ doors: [] });
  }

  let query = admin
    .from("cosec_devices")
    .select("id, label, device_code, device_category, location_id, offline_since, consecutive_failures, last_ping_at, last_ping_success, location:locations(name)")
    .eq("is_enabled", true);
  if (locationFilter) query = query.in("location_id", locationFilter);

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const doors = (data ?? [])
    .map((d) => ({
      id: d.id as string,
      label: d.label as string,
      category: d.device_category === "business_centre" ? "business_centre" : "entry_point",
      location_id: d.location_id as string | null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      location_name: ((d.location as any)?.name as string | undefined) ?? "No location",
      online: doorState(d) !== "offline",
    }))
    .sort((a, b) => a.location_name.localeCompare(b.location_name) || a.label.localeCompare(b.label));

  return NextResponse.json({ doors });
}
