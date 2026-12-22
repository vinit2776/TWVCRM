import type { SupabaseClient } from "@supabase/supabase-js";
import { randomBytes } from "crypto";
import QRCode from "qrcode";
import { generateStampReference } from "@/lib/company-stamp";
import { loadNocBundle, leadDisplayName, type NocBundle } from "@/lib/noc/bundle";
import { buildIssuedEmail } from "@/lib/noc/emails";
import { buildNocPdf } from "@/lib/noc/pdf";
import { reconcileNocPaid } from "@/lib/noc/payment-sync";
import { dotDate, issueBlocker, PURPOSE_LABELS } from "@/lib/noc/rules";
import { sendNocEmail } from "@/lib/noc/send";
import { letterFor, loadNocSettings, recordNocEvent } from "@/lib/noc/server";

export type IssueResult =
  | { ok: true; bundle: NocBundle; emailed: boolean; emailProblem: string | null }
  | { ok: false; error: string; status: number };

const fmtYmd = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const todayIst = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/** 12 characters from an alphabet without look-alikes, so a person can read it off the page and type it. */
function newVerifyCode(): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(12);
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return `NOC-${out}`;
}

/** The clean certificate for an order: letter with the date, the company stamp and seal, and the verification QR. */
export async function renderIssuedPdf(b: NocBundle, p: { stampRef: string; verifyCode: string; origin: string; issueDate: string; signatoryName: string; signatoryDesignation: string }) {
  const settings = { enabled: true, feeRoc: 0, feeGst: 0, taxPercentage: 0, signatoryName: p.signatoryName, signatoryDesignation: p.signatoryDesignation };
  const letter = letterFor(b.noc, b.contract, settings, p.issueDate);
  const verifyUrl = `${p.origin}/verify/${encodeURIComponent(p.verifyCode)}`;
  let qrDataUrl: string | null = null;
  try { qrDataUrl = await QRCode.toDataURL(verifyUrl, { width: 240, margin: 1, color: { dark: "#015E65", light: "#FFFFFF" } }); } catch { /* the printed code still verifies it */ }
  return buildNocPdf({
    letter, reference: b.reference, nocNumber: b.noc.noc_number, companyName: b.noc.company_name, draft: false,
    boldTerms: [PURPOSE_LABELS[b.noc.purpose], b.noc.company_name, b.noc.noc_address, dotDate((b.contract.agreement_date ?? b.contract.created_at ?? "").toString().slice(0, 10)), dotDate(b.contract.end_date)],
    issued: { stampRef: p.stampRef, verifyCode: p.verifyCode, verifyUrl, qrDataUrl, issuedOnLabel: fmtYmd(p.issueDate), validUntilLabel: fmtYmd(b.contract.end_date) },
  });
}

/**
 * Stamp, seal and issue. Admin only; only when the payment is recorded in full (read from the billing statement, never
 * from a flag a person can set) and the customer has accepted the terms. Makes the clean certificate once, stores it,
 * moves the order to issued (compare-and-set, so two clicks cannot issue twice), then emails it to the customer.
 */
export async function issueNoc(admin: SupabaseClient, p: { nocId: string; contractId: string; actor: { id: string; name: string | null; role: string | null }; origin: string }): Promise<IssueResult> {
  let b = await loadNocBundle(admin, { id: p.nocId });
  if (!b || b.noc.contract_id !== p.contractId) return { ok: false, error: "NOC not found", status: 404 };
  // A payment that was recorded but never reached the order is caught up first.
  if (await reconcileNocPaid(b.noc)) b = await loadNocBundle(admin, { id: p.nocId });
  if (!b) return { ok: false, error: "NOC not found", status: 404 };

  const { data: st } = b.noc.billing_statement_id
    ? await admin.from("billing_statements").select("payment_status, voided_at").eq("id", b.noc.billing_statement_id).maybeSingle()
    : { data: null };
  const paidInFull = st?.payment_status === "paid" && !st?.voided_at;
  const blocked = issueBlocker(p.actor.role, b.noc.status, paidInFull, !!b.noc.accepted_at);
  if (blocked) return { ok: false, error: blocked, status: b.noc.status === "issued" ? 409 : 403 };
  if (b.noc.status !== "paid") return { ok: false, error: "The order is not marked paid yet. Refresh and try again.", status: 409 };
  if (b.contract.end_date < todayIst()) return { ok: false, error: "The agreement has already ended, so a certificate issued now would be valid for no time. Renew the agreement first.", status: 409 };

  const settings = await loadNocSettings(admin);
  const stampRef = generateStampReference();
  const verifyCode = newVerifyCode();
  const issueDate = todayIst();
  const pdf = await renderIssuedPdf(b, { stampRef, verifyCode, origin: p.origin, issueDate, signatoryName: settings.signatoryName, signatoryDesignation: settings.signatoryDesignation });

  const path = `noc/${b.noc.id}/issued-${Date.now()}.pdf`;
  const up = await admin.storage.from("crm-documents").upload(path, pdf, { contentType: "application/pdf", upsert: false });
  if (up.error) return { ok: false, error: "The certificate could not be saved, so nothing was issued. Please try again.", status: 500 };
  const { data: doc } = await admin.from("documents").insert({
    title: `NOC ${b.noc.noc_number} issued (${stampRef})`, file_name: `${b.reference.replace("/", "-")}.pdf`, file_path: path, mime_type: "application/pdf",
    size_bytes: pdf.length, category: "noc_issued", tags: ["noc"], uploaded_by: p.actor.id,
  }).select("id").single();
  if (!doc) {
    await admin.storage.from("crm-documents").remove([path]);
    return { ok: false, error: "The certificate could not be recorded, so nothing was issued. Please try again.", status: 500 };
  }

  const now = new Date().toISOString();
  const { data: moved } = await admin.from("noc_requests")
    .update({ status: "issued", issued_at: now, issued_by: p.actor.id, stamp_reference: stampRef, verify_code: verifyCode, issued_document_id: doc.id, updated_at: now })
    .eq("id", b.noc.id).eq("status", "paid").select("id").maybeSingle();
  if (!moved) {
    await admin.from("documents").delete().eq("id", doc.id);
    await admin.storage.from("crm-documents").remove([path]);
    return { ok: false, error: "Someone else just issued or changed this order. Refresh to see where it stands.", status: 409 };
  }
  await recordNocEvent(admin, b.noc.id, "issued", {
    actorId: p.actor.id, actorLabel: p.actor.name ?? "admin",
    detail: { stamp_reference: stampRef, verify_code: verifyCode, document_id: doc.id, valid_until: b.contract.end_date, issue_date: issueDate },
  });

  const fresh = (await loadNocBundle(admin, { id: b.noc.id })) ?? b;
  const mailed = await emailIssuedCertificate(admin, fresh, p.origin, { id: p.actor.id, name: p.actor.name });
  return { ok: true, bundle: fresh, emailed: mailed.ok, emailProblem: mailed.ok ? null : mailed.error };
}

/** Email the issued certificate to the customer. Used right after issuing and again by the staff button. */
export async function emailIssuedCertificate(admin: SupabaseClient, b: NocBundle, origin: string, actor: { id: string; name: string | null }): Promise<{ ok: true } | { ok: false; error: string }> {
  if (b.noc.status !== "issued" || !b.noc.issued_document_id || !b.noc.verify_code) return { ok: false, error: "This NOC is not issued yet." };
  const to = b.noc.sent_to || b.lead?.email;
  if (!to) {
    await recordNocEvent(admin, b.noc.id, "issued_not_sent", { actorId: actor.id, actorLabel: actor.name, detail: { reason: "no email on record" } });
    return { ok: false, error: "There is no email address on record for this customer." };
  }
  const { data: doc } = await admin.from("documents").select("file_path, file_name").eq("id", b.noc.issued_document_id).maybeSingle();
  const dl = doc ? await admin.storage.from("crm-documents").download(doc.file_path) : null;
  if (!doc || !dl?.data) return { ok: false, error: "The issued certificate file could not be found." };
  const mail = buildIssuedEmail({
    customerName: leadDisplayName(b.lead), companyName: b.noc.company_name, purposeLabel: PURPOSE_LABELS[b.noc.purpose], centre: b.centreName,
    validUntilLabel: fmtYmd(b.contract.end_date), verifyUrl: `${origin}/verify/${encodeURIComponent(b.noc.verify_code)}`, reference: b.reference,
  });
  const sent = await sendNocEmail(admin, { to, subject: mail.subject, html: mail.html, attachments: [{ filename: doc.file_name, content: Buffer.from(await dl.data.arrayBuffer()), contentType: "application/pdf" }] });
  if (sent.ok) {
    await admin.from("noc_requests").update({ issued_sent_at: new Date().toISOString() }).eq("id", b.noc.id);
    await recordNocEvent(admin, b.noc.id, "issued_emailed", { actorId: actor.id, actorLabel: actor.name, detail: { to } });
    return { ok: true };
  }
  await recordNocEvent(admin, b.noc.id, "issued_not_sent", { actorId: actor.id, actorLabel: actor.name, detail: { to, error: sent.error } });
  return { ok: false, error: sent.error };
}
