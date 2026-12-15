import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { ENROLLMENT_ROLES } from "@/lib/fingerprint-enrollment";
import { checkDoor, repairDoor } from "@/lib/cosec-device-check";
import { logAudit } from "@/lib/audit";

async function authorize() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
  const admin = createAdminClient();
  const { data: me } = await admin.from("users").select("id, role, is_active").eq("auth_id", user.id).single();
  if (!me || !me.is_active || !(ENROLLMENT_ROLES as readonly string[]).includes(me.role)) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) } as const;
  }
  return { admin, userId: me.id as string } as const;
}

/** GET /api/cosec/device-check?device_id=: who the CRM expects on the door but the door does not hold. */
export async function GET(req: NextRequest) {
  const deviceId = req.nextUrl.searchParams.get("device_id");
  if (!deviceId) return NextResponse.json({ error: "device_id required" }, { status: 400 });
  const auth = await authorize();
  if ("error" in auth) return auth.error;
  const r = await checkDoor(auth.admin, deviceId);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 502 });
  return NextResponse.json({ expected: r.expected, missing: r.missing });
}

/** POST /api/cosec/device-check { device_id }: re-send every missing person to the door. */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const deviceId = typeof body?.device_id === "string" ? body.device_id : null;
  if (!deviceId) return NextResponse.json({ error: "device_id required" }, { status: 400 });
  const auth = await authorize();
  if ("error" in auth) return auth.error;
  const r = await repairDoor(auth.admin, deviceId);
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 502 });
  logAudit(auth.admin, {
    entityType: "cosec_device", entityId: deviceId, action: "update", performedBy: auth.userId,
    changes: { door_repair: { old: null, new: `${r.repaired} re-sent, ${r.failed.length} failed` } },
  });
  return NextResponse.json({ repaired: r.repaired, failed: r.failed });
}
