import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";
import { skipEnrollmentDevice } from "@/lib/staff-enrollment";
import { authorizeStaffEnrollment } from "../../_auth";

const schema = z.object({ device_id: z.string().uuid() });

/**
 * POST /api/staff-enrollments/[id]/skip-device
 * Stops waiting on a door that has not taken the person (an unreachable door, for example) so the
 * enrollment can finish on the others. The person can be added to that door later from its page.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await authorizeStaffEnrollment();
  if ("error" in auth) return auth.error;

  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });

  const res = await skipEnrollmentDevice(auth.admin, id, parsed.data.device_id, auth.userId);
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status });
  return NextResponse.json({ ok: true });
}
