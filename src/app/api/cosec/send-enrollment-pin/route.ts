import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";
import { sendDoorPinEmail, doorPinEmailProblem } from "@/lib/door-pin-email";
import { deviceCaps } from "@/lib/device-capabilities";

const schema = z.object({
  member_id: z.string().uuid(),
});

/**
 * POST /api/cosec/send-enrollment-pin
 * Resends the enrollment PIN for a contract member by email.
 * Reads the PIN from cosec_access_users (same PIN on all devices for this member).
 */
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });

  const admin = createAdminClient();

  const [{ data: member }, { data: accessRows }] = await Promise.all([
    admin.from("contract_members").select("name, email, contract_id").eq("id", parsed.data.member_id).single(),
    // All of the member's doors, not only those holding a PIN: a door with no keypad
    // holds none, and the email must say the PIN does not work there.
    admin.from("cosec_access_users")
      .select("access_pin, valid_until, device:cosec_devices(*)")
      .eq("entity_id", parsed.data.member_id)
      .eq("user_type", "member")
      .neq("enrollment_status", "deleted"),
  ]);

  if (!member) return NextResponse.json({ error: "Member not found" }, { status: 404 });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const allRows = (accessRows ?? []) as any[];
  const pinRows = allRows.filter((r) => r.access_pin && deviceCaps(r.device ?? {}).pin);
  if (pinRows.length === 0) {
    const onlyNoKeypad = allRows.length > 0 && allRows.every((r) => !deviceCaps(r.device ?? {}).pin);
    return NextResponse.json(
      {
        error: onlyNoKeypad
          ? "None of this person's doors has a keypad, so there is no PIN to send. Their fingerprint is set up at the door."
          : "No enrollment PIN found — member may not be provisioned yet",
      },
      { status: onlyNoKeypad ? 422 : 404 }
    );
  }
  // Fingerprint readers: the PIN starts fingerprint set-up. Card-only readers: it is the
  // way in until the member's card is issued. Same PIN either way, different wording.
  const onBiometricReader = pinRows.some((r) => deviceCaps(r.device ?? {}).fingerprint);
  const noPinDoors = allRows.filter((r) => !deviceCaps(r.device ?? {}).pin).map((r) => (r.device?.label as string | undefined) ?? "a door");
  const accessUser = pinRows[0];

  const pin = accessUser.access_pin;

  const { data: dbUser } = await supabase.from("users").select("id").eq("auth_id", user.id).single();
  const emailed = await sendDoorPinEmail({
    to: member.email, name: member.name, pin, purpose: onBiometricReader ? "enrollment" : "fallback", noPinDoors,
    record: { admin, contractId: member.contract_id, memberId: parsed.data.member_id, performedBy: dbUser?.id ?? null, validUntil: accessUser.valid_until ?? null },
  });
  if (!emailed.sent) {
    return NextResponse.json({ error: doorPinEmailProblem(emailed.reason, member.name) }, { status: emailed.reason === "no_email" ? 422 : 502 });
  }

  return NextResponse.json({ ok: true, email: member.email });
}
