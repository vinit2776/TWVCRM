import { NextRequest, NextResponse } from "next/server";
import { logAudit } from "@/lib/audit";
import { deviceCaps } from "@/lib/device-capabilities";
import { logEnrollmentEvent } from "@/lib/staff-enrollment";
import { authorizeStaffEnrollment } from "../../_auth";

/**
 * GET /api/staff-enrollments/[id]/pins
 * Reveals the PIN to head office so it can be read to the staff member. Every
 * reveal is audited. No PIN exists when no door the person is on has a keypad.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await authorizeStaffEnrollment();
  if ("error" in auth) return auth.error;
  const { admin, userId } = auth;

  const { data: enr } = await admin.from("staff_enrollments").select("id, employee_id").eq("id", id).maybeSingle();
  if (!enr) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { data } = await admin
    .from("cosec_access_users")
    .select("access_pin, device:cosec_devices(label, supports_biometric, supports_card, supports_pin)")
    .eq("entity_id", enr.employee_id)
    .eq("user_type", "employee")
    .neq("enrollment_status", "deleted");

  const rows = (data ?? []).map((r) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dev = (Array.isArray(r.device) ? r.device[0] : r.device) as any;
    return { label: dev?.label ?? "device", keypad: dev ? deviceCaps(dev).pin : true, pin: r.access_pin as string | null };
  });
  const pin = rows.map((r) => r.pin).find((p) => !!p) ?? null;

  await logEnrollmentEvent(admin, id, "pin_revealed", pin ? "PIN revealed to head office" : "PIN requested, none issued", { createdBy: userId });
  logAudit(admin, { entityType: "employee", entityId: enr.employee_id, action: "view", performedBy: userId, changes: { door_pin: { old: null, new: "revealed" } } });

  return NextResponse.json({
    pin,
    works_at: rows.filter((r) => r.keypad && r.pin).map((r) => r.label),
    no_keypad: rows.filter((r) => !r.keypad).map((r) => r.label),
  });
}
