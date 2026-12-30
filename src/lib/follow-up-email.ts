/**
 * The follow-up email accounts write from the receivables page: the templates,
 * and the HTML around the editable message. The invoice table is built on the
 * server from the books, so no edit to the message can change an amount.
 */

import { formatCurrency, formatDate } from "@/lib/utils";

/** Hidden in the logged HTML so the send can be told apart from invoice emails. */
export const FOLLOW_UP_MARKER = "<!-- twv:follow-up -->";
export const MAX_FOLLOW_UP_ATTACHMENTS = 10;

export const FOLLOW_UP_TEMPLATES = {
  general: "Payment reminder",
  noanswer: "We tried calling",
  callback: "After our call",
  promise: "Confirm the promised date",
  dispute: "Bill under check",
  service: "We are looking into it",
  fixed: "Problem fixed, payment pending",
} as const;

export type FollowUpTemplate = keyof typeof FOLLOW_UP_TEMPLATES;

export function draftFollowUp(
  key: FollowUpTemplate,
  o: { name: string; amount: number; reference: string; promiseDate: string },
): { subject: string; body: string } {
  const amount = formatCurrency(o.amount);
  const opening: Record<FollowUpTemplate, string> = {
    general: `This is a gentle reminder that ${amount} is pending on your account. We would be grateful if you could arrange the payment at the earliest.`,
    noanswer: `We tried calling you today about the pending payment of ${amount} but could not reach you. Could you let us know when we can expect it, or a good time to call?`,
    callback: `Thank you for your time on the phone. As requested, here are the details of the pending amount of ${amount}.`,
    promise: `Thank you for speaking with us. As discussed, we have noted that ${amount} will be paid by ${formatDate(o.promiseDate)}.`,
    dispute: "Thank you for raising your concern about the bill. We are checking it and will get back to you. Any amount not in question may be paid meanwhile.",
    service: "Thank you for telling us about the problem. We have passed it to our team, who will get in touch. The invoices are listed below for reference.",
    fixed: `The problem you reported has been attended to. We would be grateful if you could now arrange the payment of ${amount}.`,
  };
  const heading = key === "promise" ? "Payment confirmation" : "Payment follow-up";
  return {
    subject: `${heading} · ${o.reference} · The WorkVilla`,
    body: `Dear ${o.name},\n\n${opening[key]}\n\nThe invoices are listed below. If you have already paid, please share the reference so we can match it.\n\nRegards,\nAccounts Team\nThe WorkVilla`,
  };
}

export interface FollowUpItem {
  number: string;
  dueDate: string | null;
  balance: number;
  payLinkUrl: string | null;
  /** Some of it is paid, so a full-amount pay link would overcharge. */
  partPaid: boolean;
}

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function followUpHtml(body: string, items: FollowUpItem[]): string {
  const cell = "padding:8px;border-bottom:1px solid #eee;";
  const total = items.reduce((s, i) => s + i.balance, 0);
  const rows = items
    .map(
      (i) => `<tr><td style="${cell}">${escapeHtml(i.number)}</td><td style="${cell}">${i.dueDate ? formatDate(i.dueDate) : "—"}</td><td style="${cell}text-align:right;white-space:nowrap;">${formatCurrency(i.balance)}</td><td style="${cell}text-align:right;">${i.payLinkUrl ? `<a href="${escapeHtml(i.payLinkUrl)}" style="color:#015E65;font-weight:bold;">Pay</a>` : ""}</td></tr>`,
    )
    .join("");
  const notes = [
    items.some((i) => i.partPaid) ? "Where part of an invoice is already paid, please pay the balance shown by bank transfer or UPI." : "",
    items.some((i) => !i.payLinkUrl && !i.partPaid) ? "For an invoice without a Pay link, reply to this email and we will send one." : "",
  ].filter(Boolean);

  return `${FOLLOW_UP_MARKER}<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;max-width:600px;">
<div>${escapeHtml(body).replace(/\r?\n/g, "<br>")}</div>
<table style="width:100%;border-collapse:collapse;margin-top:16px;">
<tr><th align="left" style="${cell}">Invoice</th><th align="left" style="${cell}">Due</th><th align="right" style="${cell}">Balance</th><th style="${cell}"></th></tr>
${rows}
<tr><td colspan="2" style="padding:8px;font-weight:700;">Total</td><td style="padding:8px;text-align:right;font-weight:700;white-space:nowrap;">${formatCurrency(total)}</td><td></td></tr>
</table>
${notes.map((n) => `<p style="font-size:12px;color:#666;">${n}</p>`).join("")}
</div>`;
}
