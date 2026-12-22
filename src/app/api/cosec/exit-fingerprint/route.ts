import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { ENROLLMENT_ROLES } from "@/lib/fingerprint-enrollment";
import { recordEnrollmentEvent } from "@/lib/enrollment-events";
import { logAudit } from "@/lib/audit";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";

const schema = z.object({
  access_user_id: z.string().uuid(),
  // false takes the mark back, for a tick made by mistake
  done: z.boolean().default(true),
});

/**
 * POST /api/cosec/exit-fingerprint
 * Records that a person's fingerprint works at the door's slave exit unit. The controller cannot
 * report what a slave reader holds, so staff confirm it after a test scan and the CRM keeps who
 * and when.
 */
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();
  const { data: me } = await admin.from("users").select("id, role, is_active").eq("auth_id", user.id).single();
  if (!me || !me.is_active || !(ENROLLMENT_ROLES as readonly string[]).includes(me.role)) {
    return NextResponse.json({ error: "You do not have permission to change this" }, { status: 403 });
  }

  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });

  const { data: row } = await admin
    .from("cosec_access_users")
    .select("id, cosec_user_id, device:cosec_devices(label, has_exit_reader)")
    .eq("id", parsed.data.access_user_id)
    .single();
  if (!row) return NextResponse.json({ error: "Enrollment not found" }, { status: 404 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dev = row.device as any;
  if (!dev?.has_exit_reader) return NextResponse.json({ error: "This door has no exit unit set up" }, { status: 422 });

  const at = parsed.data.done ? new Date().toISOString() : null;
  const { error } = await admin.from("cosec_access_users").update({ exit_fingerprint_at: at }).eq("id", row.id);
  if (error) return NextResponse.json({ error: "Could not save" }, { status: 500 });

  if (parsed.data.done) {
    void recordEnrollmentEvent(admin, { accessUserId: row.id, kind: "exit_fingerprint_enrolled", detail: `Confirmed working at the exit unit of ${dev.label ?? "the door"}`, performedBy: me.id });
  }
  logAudit(admin, {
    entityType: "contract",
    entityId: row.id,
    action: "update",
    performedBy: me.id,
    changes: { exit_fingerprint: { old: null, new: parsed.data.done ? "confirmed" : "cleared" } },
  });
  return NextResponse.json({ ok: true, exitFingerprintAt: at });
}
