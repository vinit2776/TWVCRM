import { recordEnrollmentEventFor } from "@/lib/enrollment-events";
import { NextRequest, NextResponse } from "next/server";
import { applyDoorChange } from "@/lib/door-sync";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { provisionUser, memberCosecId, uuidToRefId, generatePin } from "@/lib/cosec";
import { z } from "zod";
import { zodErrorResponse } from "@/lib/validations";
import { isContractOperational } from "@/lib/constants";
import { sendDoorPinEmail } from "@/lib/door-pin-email";
import { deviceCaps, pinPlan, provisionFlags } from "@/lib/device-capabilities";
import { CONTRACT_ACCESS_ROLES } from "@/lib/contract-proposal-roles";
import { denyUnlessRole } from "@/lib/contract-proposal-roles-server";

const addSchema = z.object({
  name:  z.string().min(1).max(80),
  phone: z.string().min(10).max(20),
  email: z.string().trim().email("An email address is needed: the door PIN is sent by email"),
});

/** GET — list all active members for a contract with their COSEC status */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const admin = createAdminClient();

  const { data: members } = await admin
    .from("contract_members")
    .select("*")
    .eq("contract_id", id)
    .order("created_at");

  const { data: accessUsers } = await admin
    .from("cosec_access_users")
    .select("entity_id, device_id, enrollment_status, access_pin, nfc_card_number, provisioned_at, biometric_enrolled_at, card_enrolled_at, blocked_at, cosec_user_id, device:cosec_devices(label, location_id)")
    .eq("user_type", "member")
    .in("entity_id", (members ?? []).map(m => m.id));

  // Group access records by member id
  const accessByMember: Record<string, typeof accessUsers> = {};
  (accessUsers ?? []).forEach(au => {
    if (!accessByMember[au.entity_id]) accessByMember[au.entity_id] = [];
    accessByMember[au.entity_id]!.push(au);
  });

  const enriched = (members ?? []).map(m => ({
    ...m,
    access: accessByMember[m.id] ?? [],
  }));

  return NextResponse.json({ data: enriched });
}

/** POST — add a member, provision on all location devices, send enrollment SMS */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: contractId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await denyUnlessRole(supabase, user.id, CONTRACT_ACCESS_ROLES, "You do not have permission to add members");
  if (denied) return denied;

  const body = await request.json();
  const parsed = addSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json(zodErrorResponse(parsed.error), { status: 400 });

  const admin = createAdminClient();

  // Load contract for seat-count guard and location + end_date
  const { data: contract } = await admin
    .from("contracts")
    .select("id, seats, location_id, end_date, status")
    .eq("id", contractId)
    .single();
  if (!contract) return NextResponse.json({ error: "Contract not found" }, { status: 404 });

  // Seat count guard
  const { count } = await admin
    .from("contract_members")
    .select("id", { count: "exact", head: true })
    .eq("contract_id", contractId)
    .eq("is_active", true);

  if ((count ?? 0) >= (contract.seats ?? 0)) {
    return NextResponse.json({ error: `All ${contract.seats} seats are already filled` }, { status: 409 });
  }

  // Create member
  const { data: member, error: memberErr } = await admin
    .from("contract_members")
    .insert({
      contract_id: contractId,
      name: parsed.data.name,
      phone: parsed.data.phone,
      email: parsed.data.email || null,
    })
    .select()
    .single();

  if (memberErr || !member) {
    return NextResponse.json({ error: memberErr?.message ?? "Failed to create member" }, { status: 500 });
  }

  // Mirror into Contract Contacts so members don't need re-entering there.
  // Name/phone/email stay owned by the member record (edited only here);
  // designation/role/notes are free to customize independently on the contact.
  const { data: dbUser } = await supabase.from("users").select("id").eq("auth_id", user.id).single();
  await admin.from("contract_contacts").insert({
    contract_id: contractId,
    full_name: parsed.data.name,
    email: parsed.data.email || null,
    phone: parsed.data.phone,
    contact_role: "occupant",
    is_active: true,
    source_member_id: member.id,
    created_by: dbUser?.id || null,
  });

  // Provision on all COSEC devices at this location (fire-and-forget)
  if (isContractOperational(contract) && contract.location_id) {
    (async () => {
      try {
        const { data: devices } = await admin
          .from("cosec_devices")
          // select("*"): supports_card / supports_pin may not exist until their migration is applied.
          .select("*")
          .eq("location_id", contract.location_id)
          .eq("is_enabled", true)
          .eq("device_category", "entry_point"); // business_centre devices (conference/meeting rooms) are excluded

        if (!devices || devices.length === 0) return;

        const cosecUserId = memberCosecId(member.id);
        const cosecRefId  = uuidToRefId(member.id, 1, 49999);
        // One PIN across every door the person is on; issued only if a door has a keypad.
        const pin         = pinPlan(devices).issuePin ? generatePin() : null;
        const validUntil  = contract.end_date ? new Date(contract.end_date) : undefined;
        const now         = new Date().toISOString();

        const provisionedOk = await Promise.all(devices.map(async (dev) => {
          try {
            const flags = provisionFlags(dev);
            await provisionUser(
              { ip: dev.device_ip, port: dev.device_port, password: dev.device_password },
              {
                cosecUserId,
                cosecRefId,
                name: parsed.data.name.slice(0, 15),
                userActive: false,
                validUntil,
                pin: flags.pin && pin ? pin : undefined,
                selfEnrollmentEnable: flags.selfEnrollmentEnable,
              }
            );
            await admin.from("cosec_access_users").upsert({
              device_id:         dev.id,
              cosec_user_id:     cosecUserId,
              cosec_ref_id:      cosecRefId,
              user_type:         "member",
              entity_id:         member.id,
              enrollment_status: "provisioned",
              access_pin:        flags.pin ? pin : null,
              valid_until:       contract.end_date ?? null,
              provisioned_at:    now,
              updated_at:        now,
            }, { onConflict: "device_id,cosec_user_id" });
            await recordEnrollmentEventFor(admin, { deviceId: dev.id, cosecUserId, kind: "sent_to_door", detail: `Added to ${dev.label ?? "the door"}`, performedBy: dbUser?.id ?? null });
            return true;
          } catch (err) {
            console.error(`[members] provision failed on device ${dev.id}:`, err);
            return false;
          }
        }));

        // Wording depends on the reader: a fingerprint reader's PIN starts the fingerprint
        // set-up; on a card-only reader it is the way in until the member's card is issued.
        // Doors with no keypad are named in the email; if none has a keypad, no PIN goes out.
        if (!provisionedOk.some(Boolean)) return;
        const okDoors = devices.filter((_, i) => provisionedOk[i]);
        const okPinDoors = okDoors.filter((d) => deviceCaps(d).pin);
        if (!pin || okPinDoors.length === 0) return;
        const noPinDoors = okDoors.filter((d) => !deviceCaps(d).pin).map((d) => (d.label as string | null) ?? "a door");
        const onBiometricReader = okPinDoors.some((d) => deviceCaps(d).fingerprint);

        // Email the enrollment PIN. Not SMS: the only SMS template that fits is the
        // OTP one, which told tenants' staff "Your OTP … do not share" for a door PIN.
        await sendDoorPinEmail({
          to: parsed.data.email, name: parsed.data.name, pin, purpose: onBiometricReader ? "enrollment" : "fallback", noPinDoors,
          record: { admin, contractId, memberId: member.id, performedBy: dbUser?.id ?? null, validUntil: contract.end_date ?? null },
        });

      } catch (err) {
        console.error("[members] COSEC provision error:", err);
      }
    })();
  }

  return NextResponse.json({ data: member }, { status: 201 });
}

/** DELETE — deactivate member + block on all devices */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: contractId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await denyUnlessRole(supabase, user.id, CONTRACT_ACCESS_ROLES, "You do not have permission to remove members");
  if (denied) return denied;

  const { member_id } = await request.json();
  if (!member_id) return NextResponse.json({ error: "member_id required" }, { status: 400 });

  const admin = createAdminClient();

  // Verify member belongs to this contract
  const { data: member } = await admin
    .from("contract_members")
    .select("id")
    .eq("id", member_id)
    .eq("contract_id", contractId)
    .single();
  if (!member) return NextResponse.json({ error: "Member not found" }, { status: 404 });

  const now = new Date().toISOString();

  // Deactivate member
  await admin.from("contract_members").update({ is_active: false, updated_at: now }).eq("id", member_id);

  // Deactivate the mirrored Contract Contacts entry — kept as a historical
  // record (not deleted), consistent with how vouchers/COSEC are handled below.
  await admin.from("contract_contacts").update({ is_active: false, updated_at: now }).eq("source_member_id", member_id);

  // Revoke active voucher issuance linked to this member (fire-and-forget)
  (async () => {
    try {
      const { data: activeIssuance } = await admin
        .from("voucher_issuances")
        .select("id, voucher_id")
        .eq("member_id", member_id)
        .eq("is_active", true)
        .maybeSingle();

      if (activeIssuance) {
        await admin
          .from("voucher_issuances")
          .update({ is_active: false, revoked_at: now, revoke_reason: "Member removed from contract" })
          .eq("id", activeIssuance.id);

        // Return voucher to available pool if it's a repository voucher
        if (activeIssuance.voucher_id) {
          await admin
            .from("voucher_repository")
            .update({ status: "available", issued_at: null, expires_at: null })
            .eq("id", activeIssuance.voucher_id);
        }
      }
    } catch (err) {
      console.error("[members] voucher revocation on remove failed:", err);
    }
  })();

  // Block on all devices (fire-and-forget)
  (async () => {
    try {
      const { data: accessUsers } = await admin
        .from("cosec_access_users")
        .select("id, cosec_user_id, device:cosec_devices(device_ip, device_port, device_password)")
        .eq("entity_id", member_id)
        .eq("user_type", "member")
        .not("enrollment_status", "in", "(blocked,deleted)");

      await Promise.allSettled((accessUsers ?? []).map(async (au) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const dev = au.device as any;
        if (!dev) return;
        await admin.from("cosec_access_users").update({ enrollment_status: "blocked", blocked_at: now, updated_at: now }).eq("id", au.id);
        await applyDoorChange(admin, { rowId: au.id, device: { ip: dev.device_ip, port: dev.device_port, password: dev.device_password }, cosecUserId: au.cosec_user_id, active: false, queueRejected: true });
      }));
    } catch (err) {
      console.error("[members] block on remove failed:", err);
    }
  })();

  return NextResponse.json({ ok: true });
}
