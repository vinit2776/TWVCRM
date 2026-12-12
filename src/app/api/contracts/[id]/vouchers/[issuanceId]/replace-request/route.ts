import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { logAudit } from "@/lib/audit";
import { resend, EMAIL_FROM } from "@/lib/mailer";
import { createNotificationsForUsers } from "@/lib/in-app-notifications";
import { CONTRACT_ACCESS_ROLES } from "@/lib/contract-proposal-roles";
import { denyUnlessRole } from "@/lib/contract-proposal-roles-server";
import {
  VOUCHER_REPLACEMENT_APPROVAL_TYPE,
  VOUCHER_REPLACEMENT_ENTITY_TYPE,
  voucherReplacementExpiry,
} from "@/lib/voucher-replacement-approval";

const bodySchema = z.object({ reason: z.string().trim().min(1, "Reason is required").max(500) });

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

const REQUEST_COLUMNS =
  "id, status, reason, rejection_reason, expires_at, consumed_at, acted_at, requested_at, actor:users!approval_requests_acted_by_fkey(full_name, role)";

async function requesterId(supabase: Awaited<ReturnType<typeof createClient>>, authId: string) {
  const { data } = await supabase.from("users").select("id, full_name, email").eq("auth_id", authId).single();
  return data;
}

/**
 * GET /api/contracts/[id]/vouchers/[issuanceId]/replace-request
 * The signed-in user's latest replacement request for this voucher (the dialog polls this).
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; issuanceId: string }> }
) {
  const { issuanceId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await denyUnlessRole(supabase, user.id, CONTRACT_ACCESS_ROLES, "You do not have permission to replace vouchers");
  if (denied) return denied;
  const me = await requesterId(supabase, user.id);
  if (!me) return NextResponse.json({ error: "User not found" }, { status: 404 });

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("approval_requests")
    .select(REQUEST_COLUMNS)
    .eq("approval_type", VOUCHER_REPLACEMENT_APPROVAL_TYPE)
    .eq("entity_id", issuanceId)
    .eq("requested_by", me.id)
    .order("requested_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // A pending request past its expiry is shown as expired even before any cron marks it.
  if (data && data.status === "pending" && data.expires_at && new Date(data.expires_at) < new Date()) {
    await admin.from("approval_requests").update({ status: "expired" }).eq("id", data.id).eq("status", "pending");
    return NextResponse.json({ data: { ...data, status: "expired" } });
  }
  return NextResponse.json({ data });
}

/**
 * POST /api/contracts/[id]/vouchers/[issuanceId]/replace-request
 * Body: { reason: string }
 * Asks Admins and Managers to approve replacing this voucher. If this user already has a
 * pending or approved-and-unused request for the voucher, that one is returned instead.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; issuanceId: string }> }
) {
  const { id: contractId, issuanceId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = await denyUnlessRole(supabase, user.id, CONTRACT_ACCESS_ROLES, "You do not have permission to replace vouchers");
  if (denied) return denied;

  const parsed = bodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  }
  const reason = parsed.data.reason;

  const me = await requesterId(supabase, user.id);
  if (!me) return NextResponse.json({ error: "User not found" }, { status: 404 });

  const { data: issuance } = await supabase
    .from("voucher_issuances")
    .select("id, seat_number, seat_occupant_email, contract:contracts!voucher_issuances_contract_id_fkey(id, contract_number)")
    .eq("id", issuanceId)
    .eq("contract_id", contractId)
    .eq("is_active", true)
    .maybeSingle();
  if (!issuance) return NextResponse.json({ error: "Active issuance not found" }, { status: 404 });

  const contractRel = issuance.contract as { contract_number?: string } | { contract_number?: string }[] | null;
  const contractNumber = (Array.isArray(contractRel) ? contractRel[0] : contractRel)?.contract_number ?? contractId;

  const admin = createAdminClient();

  // Reuse an open request so repeated clicks never notify everyone again.
  const { data: open } = await admin
    .from("approval_requests")
    .select(REQUEST_COLUMNS)
    .eq("approval_type", VOUCHER_REPLACEMENT_APPROVAL_TYPE)
    .eq("entity_id", issuanceId)
    .eq("requested_by", me.id)
    .in("status", ["pending", "approved"])
    .is("consumed_at", null)
    .order("requested_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (open && !(open.status === "pending" && open.expires_at && new Date(open.expires_at) < new Date())) {
    return NextResponse.json({ data: open, reused: true });
  }

  // Tidy: this user's older pending requests for the voucher that ran out of time.
  await admin
    .from("approval_requests")
    .update({ status: "expired" })
    .eq("approval_type", VOUCHER_REPLACEMENT_APPROVAL_TYPE)
    .eq("entity_id", issuanceId)
    .eq("requested_by", me.id)
    .eq("status", "pending")
    .lt("expires_at", new Date().toISOString());

  const { data: created, error: insertError } = await admin
    .from("approval_requests")
    .insert({
      approval_type: VOUCHER_REPLACEMENT_APPROVAL_TYPE,
      entity_type: VOUCHER_REPLACEMENT_ENTITY_TYPE,
      entity_id: issuanceId,
      entity_reference: contractNumber,
      requested_by: me.id,
      reason,
      metadata: {
        contract_id: contractId,
        contract_number: contractNumber,
        seat_number: issuance.seat_number,
        seat_occupant_email: issuance.seat_occupant_email,
        requested_by_name: me.full_name,
      },
      expires_at: voucherReplacementExpiry(),
    })
    .select(REQUEST_COLUMNS)
    .single();
  if (insertError || !created) {
    return NextResponse.json({ error: insertError?.message ?? "Failed to create request" }, { status: 500 });
  }

  logAudit(admin, {
    entityType: "voucher",
    entityId: contractId,
    action: "update",
    performedBy: me.id,
    changes: {
      replacement_requested: { old: null, new: created.id },
      seat_number: { old: null, new: issuance.seat_number },
      reason: { old: null, new: reason },
    },
  });

  // Tell every Admin and Manager: in-app first (always), then email.
  const { data: approvers } = await admin
    .from("users")
    .select("id, email")
    .in("role", ["admin", "manager"])
    .eq("is_active", true);
  const approverList = approvers ?? [];

  const summary = `${me.full_name} asks to replace the voucher for seat ${issuance.seat_number} on ${contractNumber}. Reason: ${reason}`;
  if (approverList.length > 0) {
    await createNotificationsForUsers(approverList.map((a) => a.id), {
      type: VOUCHER_REPLACEMENT_APPROVAL_TYPE,
      title: `Voucher replacement — ${contractNumber}`,
      body: summary,
      url: "/approvals",
      entityType: VOUCHER_REPLACEMENT_ENTITY_TYPE,
      entityId: issuanceId,
    });
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://twv-crm.vercel.app";
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#111;">
      <div style="background:#015E65;padding:18px 24px;color:#fff;"><b>The WorkVilla</b><br><span style="font-size:12px;">Approval needed · Voucher replacement</span></div>
      <div style="padding:20px 24px;font-size:14px;">
        <p><b>${esc(me.full_name)}</b> asks to replace a WiFi voucher.</p>
        <table style="width:100%;border-collapse:collapse;font-size:13px;margin:12px 0;">
          <tr><td style="padding:6px 10px;background:#f9fafb;border:1px solid #e5e7eb;width:35%;"><b>Contract</b></td><td style="padding:6px 10px;border:1px solid #e5e7eb;">${esc(contractNumber)}</td></tr>
          <tr><td style="padding:6px 10px;background:#f9fafb;border:1px solid #e5e7eb;"><b>Seat</b></td><td style="padding:6px 10px;border:1px solid #e5e7eb;">${issuance.seat_number}${issuance.seat_occupant_email ? ` · ${esc(issuance.seat_occupant_email)}` : ""}</td></tr>
          <tr><td style="padding:6px 10px;background:#f9fafb;border:1px solid #e5e7eb;"><b>Reason</b></td><td style="padding:6px 10px;border:1px solid #e5e7eb;">${esc(reason)}</td></tr>
        </table>
        <p><a href="${appUrl}/approvals" style="background:#015E65;color:#fff;padding:9px 16px;border-radius:6px;text-decoration:none;display:inline-block;">Review and approve</a></p>
        <p style="color:#666;font-size:12px;">Any Admin or Manager can approve. The request expires in 24 hours.</p>
      </div>
    </div>`;
  for (const a of approverList) {
    if (!a.email) continue;
    try {
      await resend.emails.send({
        from: EMAIL_FROM,
        to: [a.email],
        subject: `Approval needed: voucher replacement — ${contractNumber} seat ${issuance.seat_number}`,
        html,
      });
    } catch (err) {
      console.error("[voucher-replace-request] email failed:", err instanceof Error ? err.message : err);
    }
  }

  return NextResponse.json({ data: created }, { status: 201 });
}
