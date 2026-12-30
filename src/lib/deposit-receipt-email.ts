import { escapeHtml } from "@/lib/html";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { DepositReceiptKind } from "@/lib/deposit-receipt-files";

/**
 * The customer email that carries the Tally receipt of a deposit, and the
 * text accounts copies into Tally. Pure: sending lives in the email route.
 */

export interface DepositReceiptFacts {
  kind: DepositReceiptKind;
  customerName: string;
  amount: number | null;
  paidAt: string | null;
  reference: string | null;
  proposalNumber: string | null;
  contractNumber: string | null;
}

/** "proposal PROP-0209", or the contract for a top-up. */
function against(f: DepositReceiptFacts): string {
  if (f.kind === "topup") return f.contractNumber ? `contract ${f.contractNumber}` : "your contract";
  return f.proposalNumber ? `proposal ${f.proposalNumber}` : "your proposal";
}

const WHAT: Record<DepositReceiptKind, string> = {
  deposit: "your security deposit",
  part: "a part of your security deposit",
  topup: "your additional security deposit",
};

export function depositReceiptSubject(f: DepositReceiptFacts): string {
  const number = f.kind === "topup" ? f.contractNumber : f.proposalNumber;
  return ["Security Deposit Receipt", number, "The WorkVilla"].filter(Boolean).join(" — ");
}

export function depositReceiptFileName(f: DepositReceiptFacts, savedPath: string): string {
  const ext = savedPath.split(".").pop()?.toLowerCase() || "pdf";
  const number = (f.kind === "topup" ? f.contractNumber : f.proposalNumber) || "deposit";
  return `Security-Deposit-Receipt-${number}.${ext}`;
}

export function depositReceiptHtml(f: DepositReceiptFacts, note?: string | null): string {
  const money = f.amount == null ? "" : ` of <strong>${escapeHtml(formatCurrency(f.amount))}</strong>`;
  const on = f.paidAt ? ` on ${escapeHtml(formatDate(f.paidAt))}` : "";
  const ref = f.reference ? ` (reference ${escapeHtml(f.reference)})` : "";
  const extra = note?.trim()
    ? `<p style="white-space:pre-wrap">${escapeHtml(note.trim())}</p>`
    : "";
  return `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden">
<div style="background:#015E65;color:#fff;padding:14px 20px;font-size:18px;font-weight:bold">The WorkVilla</div>
<div style="padding:20px;color:#333;line-height:1.5">
<p>Dear ${escapeHtml(f.customerName)},</p>
<p>We have received ${WHAT[f.kind]}${money}${on}${ref} for ${escapeHtml(against(f))}. Your receipt is attached.</p>
${extra}
<p style="color:#666;font-size:13px">The security deposit is refundable as per your agreement.</p>
<p>Regards,<br>The WorkVilla</p>
</div></div>`;
}

export interface TallyCopyInput {
  partyName: string;
  amount: number | null;
  paidAt: string | null;
  mode: string | null;
  reference: string | null;
  proposalNumber: string | null;
  contractNumber: string | null;
}

export function tallyCopyText(r: TallyCopyInput): string {
  return [
    `Party: ${r.partyName}`,
    `Amount: ${r.amount == null ? "not on file" : formatCurrency(r.amount)}`,
    `Date: ${r.paidAt ? formatDate(r.paidAt) : "not on file"}`,
    `Mode: ${r.mode || "not on file"}`,
    `Reference: ${r.reference || "not on file"}`,
    r.proposalNumber ? `Proposal: ${r.proposalNumber}` : null,
    r.contractNumber ? `Contract: ${r.contractNumber}` : null,
    "Towards: Security deposit",
  ].filter(Boolean).join("\n");
}
