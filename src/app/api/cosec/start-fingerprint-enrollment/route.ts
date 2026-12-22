import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { startFingerEnrollment } from "@/lib/cosec";
import { deviceCaps } from "@/lib/device-capabilities";
import { ENROLLMENT_ROLES, ENROLLMENT_WINDOW_SECONDS } from "@/lib/fingerprint-enrollment";
import { logAudit } from "@/lib/audit";
import { isMissingUserError, reprovisionOnDevice } from "@/lib/cosec-reprovision";
import { recordEnrollmentEvent } from "@/lib/enrollment-events";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";

const schema = z.object({
  access_user_id: z.string().uuid(),
  // Starting puts the reader into enrollment mode: whoever places a finger is enrolled as this
  // person. The caller must say they have checked who is standing at the reader.
  confirm_present: z.literal(true, { message: "Confirm the person is at the reader before starting" }),
});

/**
 * POST /api/cosec/start-fingerprint-enrollment
 * Starts a fingerprint enrollment on the door the person was provisioned on, for doors with
 * no keypad where nothing can be typed to begin one. Poll .../fingerprint-enrollment-status.
 */
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();
  const { data: me } = await admin.from("users").select("id, role, is_active").eq("auth_id", user.id).single();
  if (!me || !me.is_active || !(ENROLLMENT_ROLES as readonly string[]).includes(me.role)) {
    return NextResponse.json({ error: "You do not have permission to start an enrollment" }, { status: 403 });
  }

  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });

  const { data: row } = await admin
    .from("cosec_access_users")
    .select("id, cosec_user_id, cosec_ref_id, enrollment_status, user_type, entity_id, access_pin, valid_until, device:cosec_devices(*)")
    .eq("id", parsed.data.access_user_id)
    .single();
  if (!row) return NextResponse.json({ error: "Enrollment not found" }, { status: 404 });
  if (row.enrollment_status === "blocked" || row.enrollment_status === "deleted") {
    return NextResponse.json({ error: "This person's access is blocked. Restore it first." }, { status: 422 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dev = row.device as any;
  if (!dev || dev.is_enabled === false) return NextResponse.json({ error: "Device not found or disabled" }, { status: 404 });
  if (!deviceCaps(dev).fingerprint) {
    return NextResponse.json({ error: "This door has no fingerprint reader" }, { status: 422 });
  }

  const target = { ip: dev.device_ip, port: dev.device_port, password: dev.device_password };
  try {
    try {
      await startFingerEnrollment(target, row.cosec_user_id);
    } catch (err) {
      // The CRM may think the person is on the door while the door has lost them (reset or
      // replaced controller). Put them back from the CRM record and try once more.
      if (!isMissingUserError(err)) throw err;
      const failed = await reprovisionOnDevice(admin, row, dev);
      if (failed) {
        return NextResponse.json({ error: `The door had lost this person and they could not be put back: ${failed}` }, { status: 422 });
      }
      await startFingerEnrollment(target, row.cosec_user_id);
    }
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not start enrollment" }, { status: 422 });
  }

  // Record against the thing the person belongs to, so it shows with their other access events.
  let entityType: "contract" | "employee" = "contract";
  let entityId: string = row.entity_id;
  if (row.user_type === "employee") entityType = "employee";
  else if (row.user_type === "member") {
    const { data: m } = await admin.from("contract_members").select("contract_id").eq("id", row.entity_id).maybeSingle();
    if (m?.contract_id) entityId = m.contract_id;
  }
  void recordEnrollmentEvent(admin, { accessUserId: row.id, kind: "fingerprint_started", detail: `Started at ${dev.label ?? "the door"}`, performedBy: me.id });
  logAudit(admin, {
    entityType,
    entityId,
    action: "update",
    performedBy: me.id,
    changes: { fingerprint_enrollment_started: { old: null, new: `${dev.label ?? "door"} for ${row.cosec_user_id}` } },
  });

  return NextResponse.json({ ok: true, startedAt: new Date().toISOString(), windowSeconds: ENROLLMENT_WINDOW_SECONDS });
}
