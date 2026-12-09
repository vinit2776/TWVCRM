import type { SupabaseClient } from "@supabase/supabase-js";
import { caseAgreementGateError } from "@/lib/agreement-gate";
import { createAdminClient } from "@/lib/supabase/server";
import { applyDraftWatermark } from "@/lib/draft-watermark";
import { resolveWatermark } from "@/lib/agreement-watermark-server";
import { buildAgreementEmail, type AgreementEmailCase } from "@/lib/case-agreement-email";
import { companyStamped } from "@/lib/agreement-signature-state";
import { resend, EMAIL_FROM, EMAIL_REPLY_TO } from "@/lib/mailer";
import { logAudit } from "@/lib/audit";

/**
 * Emailing a case's Leave & License to the customer, shared by the Send button
 * and the admin's "Stamp and send".
 */
const CASE_SELECT =
  "id, case_number, client_name, client_company_name, client_email, client_phone, " +
  "aggregator_id, bill_to, " +
  "billing_profile_id, payment_timing, " +
  "aggregator:aggregators!cases_aggregator_id_fkey(name, billing_method, primary_email, primary_phone), " +
  "location:locations!cases_location_id_fkey(name)";

export type RouteCase = { aggregator_id?: string | null; aggregator?: { billing_method?: string | null } | null };

const AGREEMENT_SELECT =
  "id, status, signed_document_id, stamp_reference, variables, " +
  "generated_document:documents!case_agreements_generated_document_id_fkey(file_path, file_name), " +
  "signed_document:documents!case_agreements_signed_document_id_fkey(file_path, file_name)";

type DocRef = { file_path: string; file_name: string };
type AgreementRow = {
  id: string;
  status: string | null;
  signed_document_id: string | null;
  stamp_reference: string | null;
  variables: unknown;
  generated_document: DocRef | DocRef[] | null;
  signed_document: DocRef | DocRef[] | null;
};

export const first = <T,>(v: T | T[] | null | undefined): T | null =>
  Array.isArray(v) ? (v[0] ?? null) : (v ?? null);

export async function load(caseId: string) {
  const admin = await createAdminClient();
  const { data: caseRow } = await admin
    .from("cases").select(CASE_SELECT).eq("id", caseId).maybeSingle();
  const { data: agreementRow } = await admin
    .from("case_agreements").select(AGREEMENT_SELECT)
    .eq("case_id", caseId).eq("type", "leave_license")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  return { admin, caseRow, agreement: agreementRow as unknown as AgreementRow | null };
}

/** What the email should say about the attached copy. */
export function emailContext(agreement: AgreementRow) {
  return {
    stamped: companyStamped(agreement),
    printFormat: (agreement.variables as { print_format?: string } | null)?.print_format ?? null,
  };
}

export async function sendAgreementToCustomer(
  supabase: SupabaseClient,
  input: { caseId: string; performedBy: string; cc: string[]; requestedClean: boolean },
) {
  const { caseId, cc } = input;
  const { admin, caseRow, agreement } = await load(caseId);
  if (!caseRow) return { ok: false as const, status: 404, error: "Case not found" };
  if (!agreement) {
    return { ok: false as const, status: 404, error: "No leave & license agreement found" };
  }
  {
    const clauseBlock = await caseAgreementGateError(supabase, caseId, agreement.id);
    if (clauseBlock) return { ok: false as const, status: 409, error: clauseBlock };
  }
  if (agreement.status === "executed") {
    return { ok: false as const, status: 400, error: "This agreement is already executed." };
  }

  const email = buildAgreementEmail(caseRow as unknown as AgreementEmailCase, emailContext(agreement));
  if (email.blocked || !email.to) {
    return { ok: false as const, status: 400, error: email.blocked ?? "No recipient" };
  }

  const doc = first(agreement.signed_document) ?? first(agreement.generated_document);
  if (!doc?.file_path) {
    return { ok: false as const, status: 400, error: "No PDF has been generated for this agreement yet." };
  }

  const { data: file, error: dlError } = await admin.storage
    .from("crm-documents").download(doc.file_path);
  if (dlError || !file) {
    return { ok: false as const, status: 500, error: "Failed to read the agreement PDF" };
  }

  // Same treatment as View PDF: the stored object stays clean, the watermark
  // is composited on the way out, so an unexecuted copy is never circulated
  // without being marked as one.
  // watermark:false asks to send a clean copy; the server decides whether it
  // may. A refusal is an error rather than a silent downgrade — sending a
  // watermarked PDF to someone who was told it would be clean is worse than
  // saying no.
  const decision = await resolveWatermark({
    admin,
    caseId,
    caseRow: caseRow as RouteCase,
    agreement,
    requestedClean: input.requestedClean,
  });

  if (decision.refused) {
    return { ok: false as const, status: 400, error: decision.refused };
  }

  const original = new Uint8Array(await file.arrayBuffer());
  const draft = decision.applyWatermark;
  const bytes = draft ? await applyDraftWatermark(original) : original;
  const filename = draft ? `DRAFT-${doc.file_name}` : doc.file_name;

  const { error: sendError } = await resend.emails.send({
    from: EMAIL_FROM,
    replyTo: EMAIL_REPLY_TO,
    to: [email.to],
    ...(cc.length ? { cc } : {}),
    subject: email.subject,
    html: email.html,
    attachments: [{ filename, content: Buffer.from(bytes), contentType: "application/pdf" }],
  });

  if (sendError) {
    console.error(`[agreement-send] case ${caseId}: ${sendError.message}`);
    return { ok: false as const, status: 502, error: `Could not send: ${sendError.message}` };
  }

  // Only recorded once the send actually succeeded — a status saying it went
  // out when it did not is worse than no status at all.
  await admin
    .from("case_agreements")
    .update({
      status: agreement.status === "executed" ? agreement.status : "sent_to_client",
      sent_to_client_at: new Date().toISOString(),
      sent_to_email: email.to,
    })
    .eq("id", agreement.id);

  logAudit(supabase, {
    entityType: "case",
    entityId: caseId,
    action: "update",
    performedBy: input.performedBy,
    changes: {
      agreement_sent: {
        old: agreement.status,
        new:
          `sent to ${email.toKind}: ${email.to}` +
          `${cc.length ? ` (cc ${cc.join(", ")})` : ""}` +
          `${draft ? "" : " — CLEAN COPY, no watermark"}`,
      },
    },
  });

  return { ok: true as const, data: { to: email.to, toName: email.toName, cc, attachmentName: filename } };
}
