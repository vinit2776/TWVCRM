import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { canManageDoorGrants } from "@/lib/door-open";
import { logAudit } from "@/lib/audit";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";

async function requireAdmin() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
  const admin = createAdminClient();
  const { data: me } = await admin.from("users").select("id, role, is_active").eq("auth_id", user.id).single();
  if (!me || !me.is_active || !canManageDoorGrants(me.role)) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) } as const;
  }
  return { admin, me } as const;
}

/** GET: every floor manager with the locations they may open, and all locations to choose from. */
export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const { admin } = auth;

  const [{ data: managers }, { data: grants }, { data: locations }] = await Promise.all([
    admin.from("users").select("id, full_name, email, role").eq("role", "floor_manager").eq("is_active", true).order("full_name"),
    admin.from("door_open_grants").select("user_id, location_id"),
    admin.from("locations").select("id, name").order("name"),
  ]);

  const byUser = new Map<string, string[]>();
  for (const g of grants ?? []) {
    byUser.set(g.user_id, [...(byUser.get(g.user_id) ?? []), g.location_id]);
  }
  return NextResponse.json({
    managers: (managers ?? []).map((m) => ({ ...m, location_ids: byUser.get(m.id) ?? [] })),
    locations: locations ?? [],
  });
}

const putSchema = z.object({
  user_id: z.string().uuid(),
  location_ids: z.array(z.string().uuid()).max(100),
});

/** PUT: replace the set of locations a floor manager may open. */
export async function PUT(request: NextRequest) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const { admin, me } = auth;

  const parsed = putSchema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });
  const { user_id, location_ids } = parsed.data;

  const { data: target } = await admin.from("users").select("id, role, full_name").eq("id", user_id).single();
  if (!target || target.role !== "floor_manager") {
    return NextResponse.json({ error: "Only floor managers are given door opening by location" }, { status: 400 });
  }

  const { data: before } = await admin.from("door_open_grants").select("location_id").eq("user_id", user_id);
  const had = new Set((before ?? []).map((g) => g.location_id as string));
  const want = new Set(location_ids);

  const remove = [...had].filter((id) => !want.has(id));
  const add = [...want].filter((id) => !had.has(id));

  if (remove.length > 0) {
    const { error } = await admin.from("door_open_grants").delete().eq("user_id", user_id).in("location_id", remove);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (add.length > 0) {
    const { error } = await admin
      .from("door_open_grants")
      .insert(add.map((location_id) => ({ user_id, location_id, granted_by: me.id })));
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }

  logAudit(admin, {
    entityType: "user",
    entityId: user_id,
    action: "update",
    performedBy: me.id,
    changes: { door_opening_locations: { old: [...had].length, new: location_ids.length } },
  });

  return NextResponse.json({ ok: true, added: add.length, removed: remove.length });
}
