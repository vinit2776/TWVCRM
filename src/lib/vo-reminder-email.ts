/**
 * The combined Virtual Office reminder: one email listing every eligible
 * invoice of a billed party, with the case and customer on each row. Pure
 * rendering: no sending here.
 */
import { STAGES, fmtDate, fmtINR } from "@/lib/payment-reminder";
import type { VoReminderPartyPlan, VoReminderRow } from "@/lib/vo-reminder-plan";

export interface VoReminderEmailRow extends VoReminderRow {
  /** Payment link for this invoice, when one exists. */
  pay_url?: string | null;
}

export interface VoReminderEmail {
  subject: string;
  html: string;
  text: string;
  toneLabel: string;
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const MS_DAY = 86_400_000;
const daysBetween = (fromYmd: string, toYmd: string) =>
  Math.floor((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / MS_DAY);

function statusLabel(due: string | null, today: string): string {
  if (!due) return "No due date";
  const d = daysBetween(due, today);
  if (d < 0) return `Due in ${-d} day${d === -1 ? "" : "s"}`;
  if (d === 0) return "Due today";
  return `${d} day${d === 1 ? "" : "s"} overdue`;
}

/** Only http(s) links reach the email: anything else is dropped. */
const safeUrl = (u: string | null | undefined) => (u && /^https?:\/\//i.test(u) ? u : null);

export function buildVoReminderEmail(
  plan: Pick<VoReminderPartyPlan, "partyName" | "stageIndex" | "totalBalance" | "overdueBalance">,
  rows: readonly VoReminderEmailRow[],
  today: string
): VoReminderEmail {
  const stage = STAGES[Math.max(0, plan.stageIndex)];
  const ref = rows.length === 1 ? rows[0].statement_number ?? "your invoice" : `${rows.length} invoices`;
  const oldest = rows.find((r) => r.due_date && r.due_date <= today)?.due_date ?? null;
  const dueDesc = oldest ? `${Math.max(0, daysBetween(oldest, today))} days` : "";
  const subject = stage.subject(ref, dueDesc, fmtINR(plan.overdueBalance || plan.totalBalance));
  const intro = stage.intro.replace(/\{doc\}/g, rows.length === 1 ? "invoice" : "invoices");

  const body = rows
    .map((r) => {
      const link = safeUrl(r.pay_url);
      return `<tr>
<td style="padding:6px 8px;border-bottom:1px solid #eee">${esc(r.statement_number ?? "-")}</td>
<td style="padding:6px 8px;border-bottom:1px solid #eee">${esc(r.case_number ?? "-")}</td>
<td style="padding:6px 8px;border-bottom:1px solid #eee">${esc(r.client_name ?? "-")}</td>
<td style="padding:6px 8px;border-bottom:1px solid #eee">${r.due_date ? esc(fmtDate(r.due_date)) : "-"}</td>
<td style="padding:6px 8px;border-bottom:1px solid #eee">${esc(statusLabel(r.due_date, today))}</td>
<td style="padding:6px 8px;border-bottom:1px solid #eee;text-align:right">₹${fmtINR(r.balance_due)}</td>
<td style="padding:6px 8px;border-bottom:1px solid #eee">${link ? `<a href="${esc(link)}">Pay</a>` : ""}</td>
</tr>`;
    })
    .join("\n");

  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">
<p>Dear ${esc(plan.partyName)},</p>
<p>${esc(intro)}</p>
<table style="border-collapse:collapse;width:100%;font-size:13px">
<thead><tr style="background:#f3f4f6;text-align:left">
<th style="padding:6px 8px">Invoice</th><th style="padding:6px 8px">Case</th><th style="padding:6px 8px">Customer</th>
<th style="padding:6px 8px">Due</th><th style="padding:6px 8px">Status</th><th style="padding:6px 8px;text-align:right">Balance</th><th style="padding:6px 8px"></th>
</tr></thead>
<tbody>
${body}
</tbody>
</table>
<p style="margin-top:12px"><strong>Total outstanding: ₹${fmtINR(plan.totalBalance)}</strong>${plan.overdueBalance > 0 ? ` (of which overdue: ₹${fmtINR(plan.overdueBalance)})` : ""}</p>
<p>A statement of account is attached. If you have already paid, please reply with the payment details so we can update our records.</p>
</div>`;

  const text = [
    `Dear ${plan.partyName},`,
    "",
    intro,
    "",
    ...rows.map(
      (r) => `${r.statement_number ?? "-"} | ${r.case_number ?? "-"} | ${r.client_name ?? "-"} | ${r.due_date ? fmtDate(r.due_date) : "-"} | ${statusLabel(r.due_date, today)} | ₹${fmtINR(r.balance_due)}`
    ),
    "",
    `Total outstanding: ₹${fmtINR(plan.totalBalance)}${plan.overdueBalance > 0 ? ` (overdue: ₹${fmtINR(plan.overdueBalance)})` : ""}`,
    "A statement of account is attached. If you have already paid, please reply with the payment details.",
  ].join("\n");

  return { subject, html, text, toneLabel: stage.toneLabel };
}
