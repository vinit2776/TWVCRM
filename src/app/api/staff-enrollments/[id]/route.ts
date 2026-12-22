import { NextRequest, NextResponse } from "next/server";
import { logAudit } from "@/lib/audit";
import { deviceCaps, readerLabel } from "@/lib/device-capabilities";
import { deriveStage, STAGE_LABELS, logEnrollmentEvent } from "@/lib/staff-enrollment";
import { authorizeStaffEnrollment } from "../_auth";

/** GET /api/staff-enrollments/[id]: one enrollment with its devices and timeline. PINs are never returned here. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await authorizeStaffEnrollment();
  if ("error" in auth) return auth.error;
  const { admin } = auth;

  const { data: enr } = await admin
    .from("staff_enrollments")
    .select("id, employee_id, access_profile_id, valid_until, pushed_at, cancelled_at, created_at, created_by, employee:employees(id, full_name, phone, email, department, designation, cosec_ref_id, crm_user_id, nfc_card_number, location:locations(name))")
    .eq("id", id)
    .maybeSingle();
  if (!enr) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const [targets, events, access, profile, creator, entry] = await Promise.all([
    admin
      .from("staff_enrollment_targets")
      .select("id, device_id, state, attempts, last_error, last_attempt_at, done_at, device:cosec_devices(id, label, supports_biometric, supports_card, supports_pin, location:locations(name))")
      .eq("enrollment_id", id),
    admin.from("staff_enrollment_events").select("id, kind, detail, device_id, created_at").eq("enrollment_id", id).order("created_at", { ascending: false }).limit(50),
    admin
      .from("cosec_access_users")
      .select("id, device_id, enrollment_status, card_enrolled_at, biometric_enrolled_at, blocked_reason")
      .eq("entity_id", enr.employee_id)
      .eq("user_type", "employee")
      .neq("enrollment_status", "deleted"),
    enr.access_profile_id
      ? admin.from("employee_access_profiles").select("name").eq("id", enr.access_profile_id).maybeSingle()
      : Promise.resolve({ data: null }),
    enr.created_by ? admin.from("users").select("full_name").eq("id", enr.created_by).maybeSingle() : Promise.resolve({ data: null }),
    enr.pushed_at
      ? admin.from("access_logs").select("event_time").eq("user_type", "employee").eq("raw_event_id", 101).eq("entity_id", enr.employee_id).gte("event_time", enr.pushed_at).order("event_time", { ascending: true }).limit(1)
      : Promise.resolve({ data: [] as { event_time: string }[] }),
  ]);

  const accessByDevice = new Map((access.data ?? []).map((a) => [a.device_id as string, a]));
  const rows = (targets.data ?? []).map((t) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dev = (Array.isArray(t.device) ? t.device[0] : t.device) as any;
    const a = accessByDevice.get(t.device_id as string);
    return {
      id: t.id, device_id: t.device_id, state: t.state, attempts: t.attempts, last_error: t.last_error,
      last_attempt_at: t.last_attempt_at, done_at: t.done_at,
      device_label: dev?.label ?? "device", location_name: dev?.location?.name ?? null,
      reader: dev ? readerLabel(dev) : null,
      access_user_id: a?.id ?? null,
      caps: dev ? deviceCaps(dev) : null,
      access_status: a?.enrollment_status ?? null,
      card_enrolled_at: a?.card_enrolled_at ?? null,
      biometric_enrolled_at: a?.biometric_enrolled_at ?? null,
      blocked_reason: a?.blocked_reason ?? null,
    };
  });

  const stage = deriveStage({
    pushed_at: enr.pushed_at, cancelled_at: enr.cancelled_at, targets: rows,
    accessStatuses: (access.data ?? []).map((a) => a.enrollment_status as string),
    verified: (entry.data ?? []).length > 0,
  });

  return NextResponse.json({
    data: { ...enr, verified_at: entry.data?.[0]?.event_time ?? null, stage, stage_label: STAGE_LABELS[stage], profile_name: profile.data?.name ?? null, created_by_name: creator.data?.full_name ?? null, targets: rows, events: events.data ?? [] },
  });
}

/** DELETE /api/staff-enrollments/[id]: cancel an enrollment that has not been pushed yet. */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await authorizeStaffEnrollment();
  if ("error" in auth) return auth.error;
  const { admin, userId } = auth;

  const { data: enr } = await admin.from("staff_enrollments").select("id, employee_id, pushed_at, cancelled_at").eq("id", id).maybeSingle();
  if (!enr) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (enr.cancelled_at) return NextResponse.json({ ok: true, unchanged: true });
  if (enr.pushed_at) {
    return NextResponse.json(
      { error: "Already pushed to devices. Suspend the person from Employees instead of cancelling." },
      { status: 409 }
    );
  }

  await admin.from("staff_enrollments").update({ cancelled_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", id);
  await logEnrollmentEvent(admin, id, "cancelled", "Cancelled before push", { createdBy: userId });
  logAudit(admin, { entityType: "employee", entityId: enr.employee_id, action: "update", performedBy: userId, changes: { staff_enrollment: { old: id, new: "cancelled" } } });
  return NextResponse.json({ ok: true });
}
