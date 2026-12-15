import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { logAudit } from "@/lib/audit";
import { zodErrorResponse } from "@/lib/validations";
import { enrollPersonOnDoor } from "@/lib/staff-enroll-on-door";
import { authorizeStaffEnrollment } from "../_auth";

const schema = z
  .object({
    device_id: z.string().uuid(),
    also_at_location: z.boolean().optional(),
    employee_id: z.string().uuid().optional(),
    crm_user_id: z.string().uuid().optional(),
    new_employee: z
      .object({
        full_name: z.string().min(1),
        phone: z.string().nullable().optional(),
        email: z.string().email().nullable().optional(),
        department: z.string().nullable().optional(),
        designation: z.string().nullable().optional(),
      })
      .optional(),
  })
  .refine((v) => [v.employee_id, v.crm_user_id, v.new_employee].filter(Boolean).length === 1, {
    message: "Choose exactly one of an employee, a CRM user or a new person",
  });

/**
 * POST /api/staff-enrollments/on-door
 * Enroll one person on one door (optionally every entry door at its location), sending them to
 * the door(s) straight away. Returns the enrollment id, whose page tracks the fingerprint and card.
 */
export async function POST(request: NextRequest) {
  const auth = await authorizeStaffEnrollment();
  if ("error" in auth) return auth.error;
  const { admin, userId } = auth;

  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });
  const b = parsed.data;

  const result = await enrollPersonOnDoor(admin, {
    deviceId: b.device_id,
    alsoAtLocation: !!b.also_at_location,
    userId,
    who: b.employee_id ? { employee_id: b.employee_id } : b.crm_user_id ? { crm_user_id: b.crm_user_id } : { new_employee: b.new_employee! },
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

  logAudit(admin, {
    entityType: "employee", entityId: result.employeeId, action: "update", performedBy: userId,
    changes: { door_enrollment: { old: null, new: `${result.added} door(s) from a door page` } },
  });
  return NextResponse.json({ id: result.enrollmentId, employee_id: result.employeeId, failed: result.failed }, { status: 200 });
}
