import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createClient, createAdminClient } from "@/lib/supabase/server";
import { isInboxRole } from "@/lib/tally-handoff";
import { logAudit } from "@/lib/audit";
import { logCommunication } from "@/lib/communications-log";
import { resend, EMAIL_FROM, EMAIL_REPLY_TO } from "@/lib/mailer";
import { RECEIPT_COLUMN, receiptStoragePath, type DepositReceiptKind } from "@/lib/deposit-receipt-files";
import { loadDepositReceipt } from "@/lib/deposit-receipt-email-server";
import {
  depositReceiptFileName, depositReceiptHtml, depositReceiptSubject,
} from "@/lib/deposit-receipt-email";

/**
 * POST /api/accounting/inbox/deposits/[kind]/[id]/email
 *
 * `preview: true` returns the message as it would go out and sends nothing; it
 * works before the receipt is uploaded, so the upload dialog can show it.
 * Otherwise the saved Tally receipt is emailed to the customer and the send is
 * written to communications_log, keyed by the receipt's storage path.
 */

const bodySchema = z.object({
  preview: z.boolean().optional(),
  to: z.string().trim().email().optional(),
  cc: z.array(z.string().trim().email()).max(10).optional(),
  subject: z.string().trim().max(200).optional(),
  note: z.string().max(1000).optional(),
});

function isKind(v: string): v is DepositReceiptKind {
  return v in RECEIPT_COLUMN;
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await params;
  if (!isKind(kind)) return NextResponse.json({ error: "Unknown kind" }, { status: 400 });

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { data: actor } = await supabase.from("users").select("id, role").eq("auth_id", user.id).single();
  if (!actor || !isInboxRole(actor.role)) {
    return NextResponse.json({ error: "Not authorised to email deposit receipts" }, { status: 403 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Check the email addresses and try again" }, { status: 400 });
  const body = parsed.data;

  const admin = createAdminClient();
  const loaded = await loadDepositReceipt(admin, kind, id);
  if (!loaded) return NextResponse.json({ error: "Paid deposit not found" }, { status: 404 });

  const to = body.to || loaded.email || "";
  const cc = Array.from(new Set(body.cc ?? [])).filter((a) => a !== to);
  const subject = (body.subject || depositReceiptSubject(loaded.facts)).replace(/[\r\n]+/g, " ");
  const html = depositReceiptHtml(loaded.facts, body.note);

  if (body.preview) return NextResponse.json({ data: { to, cc, subject, html } });

  if (!to) return NextResponse.json({ error: "Enter the customer's email address" }, { status: 400 });
  const path = receiptStoragePath(loaded.proofPath);
  if (!path) return NextResponse.json({ error: "Upload the receipt before emailing it" }, { status: 409 });

  const { data: already } = await admin
    .from("communications_log")
    .select("id")
    .eq("channel", "email").eq("status", "sent").eq("attachment_url", path)
    .limit(1);
  if (already?.length) return NextResponse.json({ error: "This receipt has already been emailed" }, { status: 409 });

  const { data: file, error: fileError } = await admin.storage.from("crm-documents").download(path);
  if (fileError || !file) return NextResponse.json({ error: "The receipt file could not be read" }, { status: 500 });
  const filename = depositReceiptFileName(loaded.facts, path);

  let emailError: string | null = null;
  try {
    const r = await resend.emails.send({
      from: EMAIL_FROM,
      replyTo: EMAIL_REPLY_TO,
      to: [to],
      cc: cc.length ? cc : undefined,
      subject,
      html,
      patient: true,
      attachments: [{
        filename,
        content: Buffer.from(await file.arrayBuffer()),
        contentType: file.type || "application/pdf",
      }],
    });
    if (r.error) emailError = r.error.message || "Email provider rejected the send";
  } catch (err) {
    emailError = err instanceof Error ? err.message : String(err);
  }
  if (emailError) console.error("[deposit-receipt-email] send failed:", emailError);

  await logCommunication(admin, {
    entityType: loaded.entity.type,
    entityId: loaded.entity.id,
    channel: "email",
    recipient: to,
    cc,
    subject,
    body: html,
    attachmentUrl: path,
    attachmentName: filename,
    status: emailError ? "failed" : "sent",
    errorMessage: emailError,
    sentBy: actor.id,
  });
  if (emailError) return NextResponse.json({ error: "The email could not be sent" }, { status: 502 });

  await logAudit(admin, {
    entityType: loaded.audit.type,
    entityId: loaded.audit.id,
    action: "email_sent",
    performedBy: actor.id,
    changes: { deposit_receipt_emailed: { old: null, new: { kind, id } } },
  });

  return NextResponse.json({ data: { to, cc } });
}
