import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { zodErrorResponse } from "@/lib/validations";
import { createEmployeeRecord } from "@/lib/employee-record";
import { deriveStage, STAGE_LABELS, logEnrollmentEvent } from "@/lib/staff-enrollment";
import { authorizeStaffEnrollment } from "./_auth";

const employeeFields = z.object({
  full_name: z.string().min(1),
  phone: z.string().nullable().optional(),
  email: z.string().email().nullable().optional(),
  department: z.string().nullable().optional(),
  designation: z.string().nullable().optional(),
  location_id: z.string().uuid().nullable().optional(),
  crm_user_id: z.string().uuid().nullable().optional(),
});

const createSchema = z
  .object({
    employee_id: z.string().uuid().optional(),
    new_employee: employeeFields.optional(),
    // Enrollment is per location: name the location (all its entry doors) or specific doors in ONE location.
    location_id: z.string().uuid().optional(),
    device_ids: z.array(z.string().uuid()).min(1).optional(),
    access_profile_id: z.string().uuid().nullable().optional(),
    valid_until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  })
  .refine((v) => !!v.employee_id !== !!v.new_employee, { message: "Provide employee_id or new_employee, not both" })
  .refine((v) => !!v.location_id || !!v.device_ids, { message: "Choose the location (or the doors) to enroll at" });

/** GET /api/staff-enrollments: the board. */
export async function GET() {
  const auth = await authorizeStaffEnrollment();
  if ("error" in auth) return auth.error;
  const { admin } = auth;

  const { data: enrs, error } = await admin
    .from("staff_enrollments")
    .select("id, employee_id, pushed_at, cancelled_at, created_at, created_by, employee:employees(id, full_name, department, designation, cosec_ref_id, crm_user_id, location:locations(name))")
    .order("created_at", { ascending: false })
    .limit(300);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const rows = enrs ?? [];

  const ids = rows.map((r) => r.id as string);
  const empIds = rows.map((r) => r.employee_id as string);
  const creatorIds = [...new Set(rows.map((r) => r.created_by).filter(Boolean) as string[])];

  const [targets, access, creators, entries] = await Promise.all([
    ids.length ? admin.from("staff_enrollment_targets").select("enrollment_id, state").in("enrollment_id", ids) : { data: [] },
    empIds.length
      ? admin.from("cosec_access_users").select("entity_id, enrollment_status").eq("user_type", "employee").neq("enrollment_status", "deleted").in("entity_id", empIds)
      : { data: [] },
    creatorIds.length ? admin.from("users").select("id, full_name").in("id", creatorIds) : { data: [] },
    // Granted entries (event 101), to tell who has actually been let through a door.
    empIds.length
      ? admin.from("access_logs").select("entity_id, event_time").eq("user_type", "employee").eq("raw_event_id", 101).in("entity_id", empIds).order("event_time", { ascending: false }).limit(2000)
      : { data: [] },
  ]);

  const creatorName = new Map((creators.data ?? []).map((u) => [u.id as string, u.full_name as string]));
  const data = rows.map((r) => {
    const ts = (targets.data ?? []).filter((t) => t.enrollment_id === r.id);
    const statuses = (access.data ?? []).filter((a) => a.entity_id === r.employee_id).map((a) => a.enrollment_status as string);
    const verified = !!r.pushed_at && (entries.data ?? []).some((e) => e.entity_id === r.employee_id && e.event_time >= r.pushed_at);
    const stage = deriveStage({ pushed_at: r.pushed_at, cancelled_at: r.cancelled_at, targets: ts, accessStatuses: statuses, verified });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const emp = r.employee as any;
    return {
      id: r.id,
      stage,
      stage_label: STAGE_LABELS[stage],
      employee: {
        id: emp?.id, full_name: emp?.full_name, department: emp?.department, designation: emp?.designation,
        cosec_ref_id: emp?.cosec_ref_id, crm_linked: !!emp?.crm_user_id, location_name: emp?.location?.name ?? null,
      },
      targets_total: ts.length,
      targets_done: ts.filter((t) => t.state === "done").length,
      targets_failed: ts.filter((t) => t.state === "failed").length,
      created_by_name: r.created_by ? (creatorName.get(r.created_by as string) ?? null) : null,
      created_at: r.created_at,
      pushed_at: r.pushed_at,
    };
  });
  return NextResponse.json({ data });
}

/** POST /api/staff-enrollments: save an enrollment (nothing is sent to a device yet). */
export async function POST(request: NextRequest) {
  const auth = await authorizeStaffEnrollment();
  if ("error" in auth) return auth.error;
  const { admin, userId } = auth;

  const parsed = createSchema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });
  const body = parsed.data;

  // Doors: all enabled entry points at one location, or the chosen doors, which must share a location.
  const { data: devs } = await admin.from("cosec_devices").select("id, location_id").eq("is_enabled", true).eq("device_category", "entry_point");
  const byId = new Map((devs ?? []).map((d) => [d.id as string, d.location_id as string | null]));
  const deviceIds = body.device_ids ?? (devs ?? []).filter((d) => d.location_id === body.location_id).map((d) => d.id as string);
  if (deviceIds.length === 0) return NextResponse.json({ error: "No enabled entry-point doors at that location" }, { status: 400 });
  if (deviceIds.some((id) => !byId.has(id))) return NextResponse.json({ error: "One or more doors are not enabled entry points" }, { status: 400 });
  const locations = new Set(deviceIds.map((id) => byId.get(id) ?? null));
  if (locations.size > 1 || (body.location_id && !locations.has(body.location_id))) {
    return NextResponse.json({ error: "An enrollment covers one location. Enroll at each location separately." }, { status: 400 });
  }

  let accessProfileId = body.access_profile_id ?? null;
  if (!accessProfileId) {
    const { data: def } = await admin.from("employee_access_profiles").select("id").eq("is_default", true).maybeSingle();
    accessProfileId = def?.id ?? null;
  }

  let employeeId = body.employee_id ?? null;
  let createdEmployee = false;
  if (employeeId) {
    const { data: emp } = await admin.from("employees").select("id, is_active").eq("id", employeeId).maybeSingle();
    if (!emp) return NextResponse.json({ error: "Employee not found" }, { status: 404 });
    if (!emp.is_active) return NextResponse.json({ error: "Employee is inactive" }, { status: 400 });
    const { data: live } = await admin.from("staff_enrollments").select("id").eq("employee_id", employeeId).is("cancelled_at", null).maybeSingle();
    if (live) return NextResponse.json({ error: "This staff member already has an enrollment", id: live.id }, { status: 409 });
  } else {
    const created = await createEmployeeRecord(admin, body.new_employee!);
    if (!created.ok) return NextResponse.json({ error: created.error }, { status: created.status });
    employeeId = created.employee.id as string;
    createdEmployee = true;
  }

  const { data: enr, error } = await admin
    .from("staff_enrollments")
    .insert({ employee_id: employeeId, access_profile_id: accessProfileId, valid_until: body.valid_until ?? null, created_by: userId })
    .select("id")
    .single();

  const undo = async () => { if (createdEmployee && employeeId) await admin.from("employees").delete().eq("id", employeeId); };
  if (error || !enr) {
    await undo();
    return NextResponse.json({ error: error?.message ?? "Could not create the enrollment" }, { status: 500 });
  }

  const { error: tErr } = await admin
    .from("staff_enrollment_targets")
    .insert(deviceIds.map((device_id) => ({ enrollment_id: enr.id, device_id, state: "pending" })));
  if (tErr) {
    await admin.from("staff_enrollments").delete().eq("id", enr.id);
    await undo();
    return NextResponse.json({ error: tErr.message }, { status: 500 });
  }

  await logEnrollmentEvent(admin, enr.id, "created", `Saved for ${deviceIds.length} device(s)`, { createdBy: userId });
  logAudit(admin, {
    entityType: "employee",
    entityId: employeeId!,
    action: "create",
    performedBy: userId,
    changes: { staff_enrollment: { old: null, new: enr.id } },
  });

  return NextResponse.json({ id: enr.id, employee_id: employeeId }, { status: 201 });
}
