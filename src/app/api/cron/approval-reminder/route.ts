import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/server";
import { resend, EMAIL_FROM, EMAIL_REPLY_TO } from "@/lib/mailer";
import { pingCronHealth } from "@/lib/cron-ping";
import { sendPushToUsers } from "@/lib/push";
import { loadWaitingForMe } from "@/lib/waiting-for-me";
import { isLate } from "@/lib/waiting-for-me-types";
import { loadApprovers, reminderLine } from "@/lib/approval-alerts";

export const maxDuration = 60;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

/**
 * GET /api/cron/approval-reminder — 09:30 IST daily (04:00 UTC).
 * One push to every admin and manager who has anything waiting. Managers also get
 * a short email, because the daily digest only goes to admins; admins get their
 * list as a section of that digest instead.
 */
export async function GET(request: NextRequest) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const admin = createAdminClient();
  const approvers = await loadApprovers(admin);
  let pushes = 0;
  let emails = 0;

  for (const a of approvers) {
    const { items } = await loadWaitingForMe(admin, a);
    if (items.length === 0) continue;

    const { title, body } = reminderLine(items);
    pushes += await sendPushToUsers([a.id], { title, body, url: "/approvals", tag: "approvals-morning" });

    if (a.role === "manager" && a.email) {
      const rows = items.slice(0, 25).map((i) => `<tr><td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:13px;"><b>${esc(i.label)}</b> — ${esc(i.title)}<br><span style="color:#777">${esc(i.subtitle)}</span></td><td style="padding:6px 8px;border-bottom:1px solid #eee;font-size:12px;white-space:nowrap;color:${isLate(i) ? "#b91c1c" : "#777"}">${isLate(i) ? "Late · " : ""}${Math.max(0, Math.floor((Date.now() - new Date(i.created_at).getTime()) / 86400000))}d</td></tr>`).join("");
      try {
        await resend.emails.send({
          from: EMAIL_FROM,
          replyTo: EMAIL_REPLY_TO,
          to: [a.email],
          subject: title,
          html: `<div style="font-family:Arial,sans-serif;max-width:600px"><h2 style="color:#015E65">${esc(title)}</h2><table style="width:100%;border-collapse:collapse">${rows}</table>${items.length > 25 ? `<p style="font-size:12px;color:#777">and ${items.length - 25} more</p>` : ""}<p><a href="https://twv-crm.vercel.app/approvals" style="color:#015E65;font-weight:600">Open approvals →</a></p></div>`,
        });
        emails++;
      } catch (err) {
        console.error("[approval-reminder] email failed", err instanceof Error ? err.message : err);
      }
    }
  }

  const result = { approvers: approvers.length, pushes, emails };
  await pingCronHealth("cron/approval-reminder", "ok", result);
  return NextResponse.json(result);
}
