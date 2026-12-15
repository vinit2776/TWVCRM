import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { getUserDetailsByRefId } from "@/lib/cosec";
import { markFingerprintEnrolled } from "@/lib/fingerprint-enrollment";

/**
 * GET /api/cosec/fingerprint-enrollment-status?access_user_id=<uuid>
 *
 * Has this person's fingerprint been enrolled? Answers from the CRM record if the events
 * cron already saw it; otherwise asks the device directly so head office sees the result
 * within seconds instead of waiting for the next cron run. When the device is reached and
 * reports a finger, the person is activated and recorded here (the cron does the same later).
 * Always 200 while polling: a device that cannot be reached is reported, not thrown.
 */
export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("access_user_id");
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "access_user_id required" }, { status: 400 });

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();
  const { data: row } = await admin
    .from("cosec_access_users")
    .select("id, cosec_user_id, cosec_ref_id, enrollment_status, card_enrolled_at, biometric_enrolled_at, device:cosec_devices(*)")
    .eq("id", id)
    .single();
  if (!row) return NextResponse.json({ error: "Enrollment not found" }, { status: 404 });

  if (row.biometric_enrolled_at) return NextResponse.json({ enrolled: true, source: "recorded" });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dev = row.device as any;
  if (!dev) return NextResponse.json({ enrolled: false, deviceError: "Device record missing" });
  const device = { ip: dev.device_ip, port: dev.device_port, password: dev.device_password };

  try {
    const live = await getUserDetailsByRefId(device, row.cosec_ref_id);
    if (!live) return NextResponse.json({ enrolled: false, deviceError: "The device does not have this person" });
    // This firmware may not report a finger count at all; then only the cron's event can confirm.
    if (live.fingerCount === null) return NextResponse.json({ enrolled: false, liveCheckAvailable: false });
    if (live.fingerCount > 0) {
      await markFingerprintEnrolled(admin, row, device);
      return NextResponse.json({ enrolled: true, source: "device", fingers: live.fingerCount });
    }
    return NextResponse.json({ enrolled: false, liveCheckAvailable: true });
  } catch (err) {
    return NextResponse.json({ enrolled: false, deviceError: err instanceof Error ? err.message : "Could not reach the device" });
  }
}
