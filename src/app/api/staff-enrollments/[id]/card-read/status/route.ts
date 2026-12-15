import { NextRequest, NextResponse } from "next/server";
import { checkCardRead } from "@/lib/staff-card";
import { authorizeStaffEnrollment } from "../../../_auth";

/**
 * GET /api/staff-enrollments/[id]/card-read/status
 * One read of the reader per call. Always 200 while polling: an unreachable device is reported, not thrown.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await authorizeStaffEnrollment();
  if ("error" in auth) return auth.error;
  const { admin, userId } = auth;
  return NextResponse.json(await checkCardRead(admin, id, userId));
}
