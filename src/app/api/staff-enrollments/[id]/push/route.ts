import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";
import { pushEnrollment } from "@/lib/staff-enrollment";
import { authorizeStaffEnrollment } from "../../_auth";

const schema = z.object({ device_ids: z.array(z.string().uuid()).min(1).optional() });

/**
 * POST /api/staff-enrollments/[id]/push
 * Creates the person on every device that has not taken it yet (or only the
 * given devices). Safe to press again: devices already done are skipped, a
 * device that failed is retried. The events cron keeps retrying on its own.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await authorizeStaffEnrollment();
  if ("error" in auth) return auth.error;
  const { admin, userId } = auth;

  const raw = await request.json().catch(() => ({}));
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });

  const result = await pushEnrollment(admin, id, { deviceIds: parsed.data.device_ids, manual: true, performedBy: userId });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: 422 });
  return NextResponse.json(result);
}
