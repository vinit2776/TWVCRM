// The task spend block of the daily digest email. Pure, so it is tested without a database.

import type { SpendTotals, TaskSpendSummary } from "@/lib/task-spend-summary";

export const DIGEST_STUCK_LIMIT = 8;
const PAGE_URL = "https://twv-crm.vercel.app/facility/spend";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const money = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const asked = (t: SpendTotals) => t.awaiting + t.approved + t.to_repay + t.paid;

/** Empty string when nothing is stuck and nothing was asked this month. */
export function taskSpendDigestHtml(summary: TaskSpendSummary | null): string {
  if (!summary) return "";
  const { stuck, totals, centres, tasks, month } = summary;
  if (stuck.length === 0 && totals.count === 0) return "";

  const overdue = stuck.filter((s) => s.overdue).length;
  const heading =
    stuck.length > 0
      ? `Task Spend (${stuck.length} stuck${overdue > 0 ? `, ${overdue} overdue` : ""})`
      : "Task Spend";

  const stuckHtml = stuck.length === 0 ? "" : `
    <div style="background:${overdue > 0 ? "#fef2f2" : "#fffbeb"};border:1px solid ${overdue > 0 ? "#fecaca" : "#fde68a"};border-radius:8px;padding:12px 16px;margin-bottom:10px;">
      <p style="margin:0 0 8px;font-size:12px;color:#555;">${money(stuck.reduce((sum, s) => sum + s.amount, 0))} waiting across ${plural(stuck.length, "task spend")}.</p>
      ${stuck.slice(0, DIGEST_STUCK_LIMIT).map((s) => `
        <p style="margin:5px 0;color:#333;font-size:13px;">
          • <span style="font-weight:600;">${esc(s.issue_number ?? s.pr_number)}</span> ${esc(s.title ?? "")}, ${esc(s.centre)} — ${money(s.amount)}<br>
          <span style="color:${s.overdue ? "#b91c1c" : "#888"};">${esc(s.label)} · ${s.days}d${s.overdue ? " overdue" : ""}</span>
          <span style="color:#888;">· waiting on ${esc(s.waiting_on)}</span>
        </p>`).join("")}
      ${stuck.length > DIGEST_STUCK_LIMIT ? `<p style="margin:6px 0 0;color:#888;font-size:12px;">and ${stuck.length - DIGEST_STUCK_LIMIT} more</p>` : ""}
      <p style="margin:10px 0 0;"><a href="${PAGE_URL}" style="color:#015E65;font-size:12px;font-weight:600;text-decoration:none;">Open Task Spend →</a></p>
    </div>`;

  const monthName = new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", timeZone: "UTC" });
  const byCentre = centres
    .filter((c) => c.totals.count > 0)
    .sort((a, b) => asked(b.totals) - asked(a.totals))
    .map((c) => `${esc(c.name)} ${money(asked(c.totals))}`);
  const monthHtml = totals.count === 0 ? "" : `
    <div style="background:#f7f8fa;border:1px solid #e5e7eb;border-radius:8px;padding:10px 16px;">
      <p style="margin:0;font-size:13px;color:#333;"><span style="color:#015E65;font-weight:600;">${monthName} so far</span> · asked ${money(asked(totals))} on ${plural(tasks, "task")} · paid ${money(totals.paid)}${byCentre.length ? ` · ${byCentre.join(" · ")}` : ""}</p>
    </div>`;

  return `
    <h2 style="color:#015E65;font-size:15px;margin:0 0 12px;border-bottom:2px solid #015E65;padding-bottom:6px;">${heading}</h2>
    <div style="margin-bottom:24px;">${stuckHtml}${monthHtml}</div>`;
}
