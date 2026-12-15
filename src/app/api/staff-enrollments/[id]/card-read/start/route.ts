import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";
import { startCardRead } from "@/lib/staff-card";
import { authorizeStaffEnrollment } from "../../../_auth";

const schema = z.object({
  device_id: z.string().uuid(),
  // Whoever taps a card in the window gets it saved as this person. The caller says they checked who is at the reader.
  confirm_present: z.literal(true, { message: "Confirm the person is at the reader before starting" }),
});

/** POST /api/staff-enrollments/[id]/card-read/start: opens a 60 s window on one device. Poll .../card-read/status. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await authorizeStaffEnrollment();
  if ("error" in auth) return auth.error;
  const { admin, userId } = auth;

  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });

  const res = await startCardRead(admin, id, parsed.data.device_id, userId);
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status });
  return NextResponse.json(res);
}
