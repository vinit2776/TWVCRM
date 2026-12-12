import { NextRequest, NextResponse } from "next/server";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import {
  createUnifiVoucher,
  revokeUnifiVoucher,
  calcVoucherMinutes,
  buildVoucherNote,
  siteConfigFromLocation,
  siteConfigForStoredVoucher,
  unifiFailureReason,
  UnifiConfigError,
} from "@/lib/unifi";
import { voucherValidUntil } from "@/lib/voucher-validity";
import { CONTRACT_ACCESS_ROLES } from "@/lib/contract-proposal-roles";
import { denyUnlessRole } from "@/lib/contract-proposal-roles-server";
import { checkReplacementApproval } from "@/lib/voucher-replacement-approval";

/**
 * POST /api/contracts/[id]/vouchers/[issuanceId]/replace
 * Replace a voucher once an Admin or Manager has approved the request (see
 * replace-request). Pool vouchers are swapped for another pool code; UniFi vouchers
 * are re-issued on the controller (this is also how a voucher that hit the one-year
 * cap is renewed for a longer contract).
 * Body: { approval_id: string, revoke_reason: string }
 * The approval is claimed first so it can be used once; if the replacement fails the
 * claim is released so the requester can retry without asking again.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; issuanceId: string }> }
) {
  const { id, issuanceId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await denyUnlessRole(supabase, user.id, CONTRACT_ACCESS_ROLES, "You do not have permission to replace vouchers");
  if (denied) return denied;

  const body = await request.json();
  const { approval_id, revoke_reason } = body as {
    approval_id: string;
    revoke_reason: string;
  };

  if (!approval_id) {
    return NextResponse.json({ error: "Approval required" }, { status: 400 });
  }

  if (!revoke_reason) {
    return NextResponse.json({ error: "Revoke reason is required" }, { status: 400 });
  }

  const { data: me } = await supabase.from("users").select("id").eq("auth_id", user.id).single();
  if (!me) return NextResponse.json({ error: "User not found" }, { status: 404 });

  // Step 1: Check the approval and claim it (single use)
  const admin = createAdminClient();
  const { data: approval } = await admin
    .from("approval_requests")
    .select("approval_type, entity_id, requested_by, status, expires_at, consumed_at")
    .eq("id", approval_id)
    .maybeSingle();
  const check = checkReplacementApproval(approval, { userId: me.id, issuanceId });
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: 400 });

  const { data: claimed } = await admin
    .from("approval_requests")
    .update({ consumed_at: new Date().toISOString() })
    .eq("id", approval_id)
    .eq("status", "approved")
    .is("consumed_at", null)
    .select("id")
    .maybeSingle();
  if (!claimed) {
    return NextResponse.json({ error: "This approval has already been used" }, { status: 409 });
  }

  const response = await replaceApprovedVoucher(supabase, user.id, id, issuanceId, revoke_reason);
  if (response.status >= 400) {
    await admin.from("approval_requests").update({ consumed_at: null }).eq("id", approval_id);
  }
  return response;
}

async function replaceApprovedVoucher(
  supabase: Awaited<ReturnType<typeof createClient>>,
  authUserId: string,
  id: string,
  issuanceId: string,
  revoke_reason: string
): Promise<NextResponse> {
  // Step 2: Fetch the existing issuance
  const { data: oldIssuance, error: fetchError } = await supabase
    .from("voucher_issuances")
    .select("*, voucher:voucher_repository!voucher_issuances_voucher_id_fkey(id, voucher_code, status, validity_days)")
    .eq("id", issuanceId)
    .eq("contract_id", id)
    .eq("is_active", true)
    .single();

  if (fetchError || !oldIssuance) {
    return NextResponse.json({ error: "Active issuance not found" }, { status: 404 });
  }

  // Fetch contract for validation
  const { data: contract } = await supabase
    .from("contracts")
    .select("*")
    .eq("id", id)
    .single();

  if (!contract) {
    return NextResponse.json({ error: "Contract not found" }, { status: 404 });
  }

  // ── UniFi-issued voucher: re-issue on the controller ────────────────
  if (oldIssuance.unifi_voucher_id) {
    if (!contract.location_id) {
      return NextResponse.json({ error: "Contract has no location to issue a UniFi voucher for" }, { status: 400 });
    }
    const { data: location } = await supabase
      .from("locations")
      .select("code, unifi_site_id, unifi_console_id, name")
      .eq("id", contract.location_id)
      .single();
    if (!location) {
      return NextResponse.json({ error: "Location not found" }, { status: 404 });
    }

    let siteConfig: ReturnType<typeof siteConfigFromLocation>;
    try {
      siteConfig = siteConfigFromLocation(location);
    } catch (err) {
      if (err instanceof UnifiConfigError) return NextResponse.json({ error: err.message }, { status: 400 });
      throw err;
    }

    const { data: dbUser } = await supabase
      .from("users")
      .select("id")
      .eq("auth_id", authUserId)
      .single();

    // New voucher first: if UniFi refuses, the customer's current code is untouched.
    let newUnifiId: string;
    let newUnifiCode: string;
    try {
      const created = await createUnifiVoucher(
        {
          durationMinutes: calcVoucherMinutes(contract.end_date),
          note: buildVoucherNote(location.code, `${contract.contract_number}_seat${oldIssuance.seat_number}`),
          quota: 2,
        },
        siteConfig
      );
      newUnifiId = created.id;
      newUnifiCode = created.code;
    } catch (err) {
      console.error("[unifi] voucher replacement failed:", err);
      return NextResponse.json(
        { error: `Failed to create the replacement UniFi voucher (${unifiFailureReason(err)}). The current voucher was not changed.` },
        { status: 502 }
      );
    }

    const now = new Date().toISOString();
    const { error: deactivateError } = await supabase
      .from("voucher_issuances")
      .update({ is_active: false, revoked_at: now, revoke_reason })
      .eq("id", issuanceId);

    if (deactivateError) {
      await revokeUnifiVoucher(newUnifiId, siteConfig);
      return NextResponse.json({ error: deactivateError.message }, { status: 500 });
    }

    const { data: newIssuance, error: insertError } = await supabase
      .from("voucher_issuances")
      .insert({
        contract_id: id,
        voucher_id: null,
        lead_id: oldIssuance.lead_id,
        seat_number: oldIssuance.seat_number,
        issued_by: dbUser?.id,
        valid_from: contract.start_date,
        valid_until: voucherValidUntil(contract.end_date),
        seat_occupant_email: oldIssuance.seat_occupant_email,
        member_id: oldIssuance.member_id,
        is_active: true,
        replaces_issuance_id: issuanceId,
        unifi_voucher_id: newUnifiId,
        unifi_code: newUnifiCode,
        unifi_console_id: siteConfig.consoleId,
        unifi_location_code: location.code ?? null,
      })
      .select("*")
      .single();

    if (insertError) {
      // Put things back: kill the unused new voucher, reactivate the old row.
      await revokeUnifiVoucher(newUnifiId, siteConfig);
      await supabase
        .from("voucher_issuances")
        .update({ is_active: true, revoked_at: null, revoke_reason: null })
        .eq("id", issuanceId);
      return NextResponse.json({ error: insertError.message }, { status: 500 });
    }

    // Kill the old code on the controller (the console that issued it).
    await revokeUnifiVoucher(
      oldIssuance.unifi_voucher_id,
      await siteConfigForStoredVoucher({ consoleId: oldIssuance.unifi_console_id, locationId: contract.location_id })
    );

    if (dbUser?.id) {
      logAudit(supabase, {
        entityType: "voucher",
        entityId: id,
        action: "update",
        performedBy: dbUser.id,
        changes: {
          action: { old: null, new: "replacement" },
          seat_number: { old: oldIssuance.seat_number, new: oldIssuance.seat_number },
          revoke_reason: { old: null, new: revoke_reason },
          old_issuance_id: { old: issuanceId, new: newIssuance.id },
        },
      });
    }

    return NextResponse.json({
      data: newIssuance,
      message: "Voucher replaced successfully",
      old_voucher_code: oldIssuance.unifi_code ?? null,
      new_voucher_code: newUnifiCode,
    });
  }

  // Step 3: Find a replacement voucher from pool
  const validityDays = oldIssuance.voucher?.validity_days;

  if (!validityDays) {
    return NextResponse.json(
      { error: "Cannot determine voucher validity for replacement" },
      { status: 400 }
    );
  }

  let replaceQuery = supabase
    .from("voucher_repository")
    .select("*")
    .eq("status", "available")
    .eq("validity_days", validityDays);
  if (contract.location_id) replaceQuery = replaceQuery.eq("location_id", contract.location_id);
  replaceQuery = replaceQuery.order("uploaded_at", { ascending: true }).limit(1);

  const { data: replacementVouchers } = await replaceQuery;

  if (!replacementVouchers || replacementVouchers.length === 0) {
    return NextResponse.json(
      { error: "No replacement vouchers available in the pool. Please upload more vouchers first." },
      { status: 400 }
    );
  }

  const newVoucher = replacementVouchers[0];
  const now = new Date().toISOString();

  // Get DB user
  const { data: dbUser } = await supabase
    .from("users")
    .select("id")
    .eq("auth_id", authUserId)
    .single();

  // Step 4: Revoke old issuance
  const { error: revokeError } = await supabase
    .from("voucher_issuances")
    .update({
      is_active: false,
      revoked_at: now,
      revoke_reason: revoke_reason,
    })
    .eq("id", issuanceId);

  if (revokeError) {
    return NextResponse.json({ error: revokeError.message }, { status: 500 });
  }

  // Step 5: Revoke old voucher in repository
  await supabase
    .from("voucher_repository")
    .update({ status: "revoked" })
    .eq("id", oldIssuance.voucher_id);

  // Step 6: Mark new voucher as issued
  const { error: markError } = await supabase
    .from("voucher_repository")
    .update({
      status: "issued",
      issued_at: now,
      expires_at: contract.end_date,
    })
    .eq("id", newVoucher.id);

  if (markError) {
    return NextResponse.json({ error: markError.message }, { status: 500 });
  }

  // Step 7: Create new issuance
  const { data: newIssuance, error: insertError } = await supabase
    .from("voucher_issuances")
    .insert({
      contract_id: id,
      voucher_id: newVoucher.id,
      lead_id: oldIssuance.lead_id,
      seat_number: oldIssuance.seat_number,
      issued_by: dbUser?.id,
      valid_from: contract.start_date,
      valid_until: contract.end_date,
      seat_occupant_email: oldIssuance.seat_occupant_email,
      is_active: true,
      replaces_issuance_id: issuanceId,
    })
    .select("*, voucher:voucher_repository!voucher_issuances_voucher_id_fkey(id, voucher_code, status, metadata, expires_at, validity_days)")
    .single();

  if (insertError) {
    return NextResponse.json({ error: insertError.message }, { status: 500 });
  }

  // Step 8: Audit log
  if (dbUser?.id) {
    logAudit(supabase, {
      entityType: "voucher",
      entityId: id,
      action: "update",
      performedBy: dbUser.id,
      changes: {
        action: { old: null, new: "replacement" },
        seat_number: { old: oldIssuance.seat_number, new: oldIssuance.seat_number },
        old_voucher_code: { old: oldIssuance.voucher?.voucher_code, new: null },
        new_voucher_code: { old: null, new: newVoucher.voucher_code },
        revoke_reason: { old: null, new: revoke_reason },
        old_issuance_id: { old: issuanceId, new: newIssuance.id },
      },
    });
  }

  return NextResponse.json({
    data: newIssuance,
    message: "Voucher replaced successfully",
    old_voucher_code: oldIssuance.voucher?.voucher_code,
    new_voucher_code: newVoucher.voucher_code,
  });
}
