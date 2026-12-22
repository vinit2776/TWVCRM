import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { openDoor } from "@/lib/cosec";
import { logAudit } from "@/lib/audit";
import { canOpenDoorAt, isGrantedRole, reasonProblem, DOOR_OPEN_REASON_LABEL } from "@/lib/door-open";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";

const schema = z.object({
  device_id: z.string().uuid(),
  reason_code: z.string().min(1),
  note: z.string().trim().max(300).optional(),
});

/**
 * POST /api/cosec/open-door
 * Opens a door from the CRM. Allowed: admin, IT manager and IT technician at every location,
 * floor managers only at locations an admin ticked for them. A reason is required, and every
 * attempt (opened or failed) is written to door_open_log.
 */
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });
  const { device_id, reason_code, note } = parsed.data;

  const problem = reasonProblem(reason_code, note);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  const admin = createAdminClient();
  const { data: me } = await admin
    .from("users")
    .select("id, role, full_name, is_active")
    .eq("auth_id", user.id)
    .single();
  if (!me || !me.is_active) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { data: deviceRow, error: deviceErr } = await admin
    .from("cosec_devices")
    .select("id, label, device_ip, device_port, device_password, location_id, location:locations(name)")
    .eq("id", device_id)
    .eq("is_enabled", true)
    .single();
  if (deviceErr || !deviceRow) {
    return NextResponse.json({ error: "Device not found or disabled" }, { status: 404 });
  }

  let granted: string[] = [];
  if (isGrantedRole(me.role)) {
    const { data: grants } = await admin.from("door_open_grants").select("location_id").eq("user_id", me.id);
    granted = (grants ?? []).map((g) => g.location_id as string);
  }
  if (!canOpenDoorAt(me.role, granted, deviceRow.location_id)) {
    return NextResponse.json({ error: "You are not allowed to open doors at this location" }, { status: 403 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const locationName = (deviceRow.location as any)?.name ?? null;
  let failure: string | null = null;
  try {
    await openDoor({ ip: deviceRow.device_ip, port: deviceRow.device_port, password: deviceRow.device_password });
  } catch (err) {
    failure = err instanceof Error ? err.message : "Door open failed";
  }

  // Opened and failed attempts are both recorded. The log is append only, so it is written once with the
  // result; if that write fails the caller is told (`logged: false`) instead of the open being hidden.
  const { error: logErr } = await admin.from("door_open_log").insert({
    device_id,
    device_label: deviceRow.label,
    location_id: deviceRow.location_id,
    location_name: locationName,
    opened_by: me.id,
    opened_by_name: me.full_name,
    opened_by_role: me.role,
    reason_code,
    note: note || null,
    result: failure ? "failed" : "opened",
    error: failure ? failure.slice(0, 300) : null,
  });
  if (logErr) console.error("[open-door] could not write the log:", logErr.message);

  logAudit(admin, {
    entityType: "location",
    entityId: deviceRow.location_id ?? device_id,
    action: "update",
    performedBy: me.id,
    changes: {
      door_opened: {
        old: null,
        new: `${deviceRow.label}: ${DOOR_OPEN_REASON_LABEL[reason_code]}${note ? ` (${note})` : ""}${failure ? ` — failed: ${failure}` : ""}`,
      },
    },
  });

  if (failure) return NextResponse.json({ error: failure }, { status: 422 });
  return NextResponse.json({ ok: true, logged: !logErr });
}
