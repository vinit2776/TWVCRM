import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { resend, EMAIL_FROM } from "@/lib/mailer";
import {
  OTP_EXPIRY_MINUTES,
  OTP_MAX_ATTEMPTS,
  OTP_REQUEST_LIMIT,
  OTP_REQUEST_WINDOW_MINUTES,
} from "@/lib/constants";
import { dltSms } from "@/lib/whatsapp";

/**
 * POST /api/admin/otp — Generate OTP for voucher replacement
 * Body: { reference_id: string, purpose?: string }
 * Sends OTP email to all admin + manager users
 */
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json();
  const { reference_id, purpose } = body as {
    reference_id: string;
    purpose?: string;
  };

  if (!reference_id) {
    return NextResponse.json({ error: "reference_id is required" }, { status: 400 });
  }

  // Get requester's DB user
  const { data: dbUser } = await supabase
    .from("users")
    .select("id, full_name")
    .eq("auth_id", user.id)
    .single();

  if (!dbUser) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const resolvedPurpose = purpose || "voucher_replacement";

  // Reuse: if this user already has a live, unused OTP for the same reference and
  // purpose, hand it back instead of notifying every admin/manager again. Covers
  // double-clicks, dialog reopen and "didn't get it, press again".
  const nowIso = new Date().toISOString();
  const { data: existing } = await supabase
    .from("admin_otp")
    .select("id, expires_at, attempts")
    .eq("requested_by", dbUser.id)
    .eq("reference_id", reference_id)
    .eq("purpose", resolvedPurpose)
    .eq("is_used", false)
    .gt("expires_at", nowIso)
    .lt("attempts", OTP_MAX_ATTEMPTS)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existing) {
    return NextResponse.json({
      otp_id: existing.id,
      expires_at: existing.expires_at,
      reused: true,
      sent_to_count: 0,
      sms_sent_to_count: 0,
      message: "An OTP was already sent for this request and is still valid. Check your email or SMS.",
    });
  }

  // Rate limit: each new OTP emails + SMSes every admin/manager.
  const windowStart = new Date(Date.now() - OTP_REQUEST_WINDOW_MINUTES * 60 * 1000).toISOString();
  const { count: recentCount } = await supabase
    .from("admin_otp")
    .select("id", { count: "exact", head: true })
    .eq("requested_by", dbUser.id)
    .gte("created_at", windowStart);

  if ((recentCount ?? 0) >= OTP_REQUEST_LIMIT) {
    return NextResponse.json(
      { error: `Too many OTP requests. Please wait up to ${OTP_REQUEST_WINDOW_MINUTES} minutes before requesting another.` },
      { status: 429 }
    );
  }

  // Generate 6-digit OTP
  const otpCode = String(Math.floor(100000 + Math.random() * 900000));
  const expiresAt = new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000).toISOString();

  // Store in DB
  const { data: otp, error: insertError } = await supabase
    .from("admin_otp")
    .insert({
      otp_code: otpCode,
      purpose: resolvedPurpose,
      reference_id,
      requested_by: dbUser.id,
      expires_at: expiresAt,
    })
    .select("id, expires_at")
    .single();

  if (insertError) {
    return NextResponse.json({ error: insertError.message }, { status: 500 });
  }

  // Fetch all admin + manager users' emails + phones for OTP delivery
  const { data: approvers } = await supabase
    .from("users")
    .select("email, full_name, role, phone")
    .in("role", ["admin", "manager"])
    .eq("is_active", true);

  const approverEmails = (approvers || []).map((a) => a.email).filter(Boolean);

  if (approverEmails.length === 0) {
    return NextResponse.json(
      { error: "No admin or manager users found to receive OTP" },
      { status: 500 }
    );
  }

  // Build OTP email HTML (reused for each recipient)
  const otpEmailHtml = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
      <div style="background-color: #015E65; padding: 24px 32px;">
        <h1 style="color: #ffffff; margin: 0; font-size: 22px; font-weight: bold;">The WorkVilla</h1>
        <p style="color: #00AE6C; margin: 4px 0 0; font-size: 12px;">Voucher Replacement Authorization</p>
      </div>
      <div style="padding: 32px;">
        <p style="color: #1a1b1e; font-size: 15px;">A voucher replacement has been requested.</p>
        <p style="color: #333; font-size: 14px;">
          <strong>${dbUser.full_name}</strong> is requesting authorization to replace a voucher.
        </p>
        <div style="text-align: center; margin: 24px 0; padding: 20px; background: #f0faf5; border-radius: 8px; border: 2px solid #015E65;">
          <p style="color: #015E65; font-size: 13px; margin: 0 0 8px;">Your OTP Code</p>
          <p style="color: #015E65; font-size: 36px; font-weight: bold; margin: 0; letter-spacing: 8px; font-family: monospace;">${otpCode}</p>
          <p style="color: #666; font-size: 12px; margin: 8px 0 0;">Expires in ${OTP_EXPIRY_MINUTES} minutes</p>
        </div>
        <p style="color: #555; font-size: 13px;">Share this code with the requesting staff member to authorize the voucher replacement. Do not share if you are unsure about the request.</p>
      </div>
      <div style="background-color: #015E65; padding: 16px 32px; text-align: center;">
        <p style="color: #ffffff; margin: 0; font-size: 11px;">SREE DESIGN INFRASTRUCTURE PVT LTD</p>
        <p style="color: rgba(255,255,255,0.7); margin: 4px 0 0; font-size: 10px;">Prakash Presidium, 110, MG Road, Nungambakkam, Chennai - 600034 | +91 97910 97900</p>
      </div>
    </div>
  `;

  // Send OTP email individually to each approver (matches working voucher email pattern)
  let emailsSent = 0;
  const emailErrors: string[] = [];

  for (const approverEmail of approverEmails) {
    try {
      const sendResult = await resend.emails.send({
        from: EMAIL_FROM,
        to: [approverEmail],
        subject: `Voucher Replacement OTP — ${otpCode}`,
        html: otpEmailHtml,
      });

      if (sendResult.error) {
        console.error(`OTP email error for ${approverEmail}:`, sendResult.error);
        emailErrors.push(`${approverEmail}: ${sendResult.error.message}`);
      } else {
        console.log(`OTP email sent to ${approverEmail}, id: ${sendResult.data?.id}`);
        emailsSent++;
      }
    } catch (err) {
      console.error(`OTP email exception for ${approverEmail}:`, err);
      emailErrors.push(`${approverEmail}: delivery exception`);
    }
  }

  if (emailsSent === 0) {
    return NextResponse.json(
      { error: `OTP created but all emails failed: ${emailErrors.join("; ")}` },
      { status: 500 }
    );
  }

  // DLT SMS: send OTP to all approvers with a phone number (fire-and-forget)
  const approverPhones = (approvers || [])
    .map((a) => a.phone)
    .filter((p): p is string => !!p && p.trim().length >= 10);

  for (const phone of approverPhones) {
    dltSms.otp(phone, otpCode, otp.id).catch(console.error);
  }

  return NextResponse.json({
    otp_id: otp.id,
    expires_at: otp.expires_at,
    sent_to_count: emailsSent,
    sms_sent_to_count: approverPhones.length,
  });
}

/**
 * PUT /api/admin/otp — Verify OTP
 * Body: { otp_id: string, otp_code: string }
 */
export async function PUT(request: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json();
  const { otp_id, otp_code } = body as { otp_id: string; otp_code: string };

  if (!otp_id || !otp_code) {
    return NextResponse.json({ error: "otp_id and otp_code are required" }, { status: 400 });
  }

  // Fetch the OTP record
  const { data: otpRecord, error: fetchError } = await supabase
    .from("admin_otp")
    .select("*")
    .eq("id", otp_id)
    .single();

  if (fetchError || !otpRecord) {
    return NextResponse.json({ valid: false, reason: "OTP not found" }, { status: 404 });
  }

  // Check if already used
  if (otpRecord.is_used) {
    return NextResponse.json({ valid: false, reason: "OTP has already been used" }, { status: 400 });
  }

  // Check expiry
  if (new Date(otpRecord.expires_at) < new Date()) {
    return NextResponse.json({ valid: false, reason: "OTP has expired" }, { status: 400 });
  }

  // Check max attempts
  if (otpRecord.attempts >= OTP_MAX_ATTEMPTS) {
    // Invalidate it
    await supabase
      .from("admin_otp")
      .update({ is_used: true })
      .eq("id", otp_id);
    return NextResponse.json(
      { valid: false, reason: "Too many attempts. OTP has been invalidated." },
      { status: 400 }
    );
  }

  // Increment attempts
  await supabase
    .from("admin_otp")
    .update({ attempts: otpRecord.attempts + 1 })
    .eq("id", otp_id);

  // Verify code
  if (otpRecord.otp_code !== otp_code) {
    const remaining = OTP_MAX_ATTEMPTS - (otpRecord.attempts + 1);
    return NextResponse.json(
      { valid: false, reason: `Invalid OTP code. ${remaining} attempt${remaining !== 1 ? "s" : ""} remaining.` },
      { status: 400 }
    );
  }

  // Mark as used
  await supabase
    .from("admin_otp")
    .update({ is_used: true, verified_at: new Date().toISOString() })
    .eq("id", otp_id);

  return NextResponse.json({
    valid: true,
    reference_id: otpRecord.reference_id,
  });
}
