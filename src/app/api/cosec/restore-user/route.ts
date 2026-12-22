import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { applyDoorChange } from "@/lib/door-sync";
import { logAudit } from "@/lib/audit";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";

const schema = z.object({
  access_user_id: z.string().uuid(),
});

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });

  const admin = createAdminClient();

  const { data: row } = await admin
    .from("cosec_access_users")
    .select("cosec_user_id, enrollment_status, device:cosec_devices(device_ip, device_port, device_password)")
    .eq("id", parsed.data.access_user_id)
    .single();

  if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dev = row.device as any;
  const device = { ip: dev.device_ip, port: dev.device_port, password: dev.device_password };

  const change = await applyDoorChange(admin, {
    rowId: parsed.data.access_user_id,
    device,
    cosecUserId: row.cosec_user_id,
    active: true,
  });
  if (!change.synced && !change.queued) {
    return NextResponse.json({ error: change.error ?? "Device error" }, { status: 422 });
  }

  const now = new Date().toISOString();
  await admin
    .from("cosec_access_users")
    .update({ enrollment_status: "biometric_enrolled", blocked_at: null, updated_at: now })
    .eq("id", parsed.data.access_user_id);

  // Audit trail — security-critical action
  logAudit(admin, {
    entityType: "cosec_access_user",
    entityId: parsed.data.access_user_id,
    action: "enable",
    performedBy: user.id,
    changes: { enrollment_status: { old: row.enrollment_status, new: "biometric_enrolled" } },
  });

  return NextResponse.json({
    ok: true,
    queued: change.queued,
    ...(change.queued ? { message: "Door is offline. Saved, and it will be applied when the door is back." } : {}),
  });
}
