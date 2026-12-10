import { resend, EMAIL_FROM, EMAIL_REPLY_TO } from "@/lib/mailer";

export type DoorHealthNotice =
  | { kind: "down"; label: string; code: string | null; error: string }
  | { kind: "up"; label: string; code: string | null };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** One email per cron run covering every door that just went offline or came back. */
export async function sendDoorHealthEmail(notices: DoorHealthNotice[]): Promise<void> {
  const down = notices.filter((n) => n.kind === "down");
  const up = notices.filter((n) => n.kind === "up");
  if (down.length === 0 && up.length === 0) return;

  const name = (n: DoorHealthNotice) => esc(`${n.code ? `${n.code} — ` : ""}${n.label}`);
  const parts: string[] = [];
  if (down.length) parts.push(`${down.length} door${down.length > 1 ? "s" : ""} offline`);
  if (up.length) parts.push(`${up.length} back online`);

  const downHtml = down.length
    ? `<p><strong>Offline for about 15 minutes. The CRM cannot reach:</strong></p><ul>${down
        .map((n) => `<li>${name(n)}<br><span style="color:#6b7280;font-size:12px;">${esc(n.kind === "down" ? n.error : "")}</span></li>`)
        .join("")}</ul>
       <p>Already-enrolled people can still open these doors. New enrollments, revokes and the remote open-door action wait until the door is reachable.</p>`
    : "";
  const upHtml = up.length
    ? `<p><strong>Back online:</strong></p><ul>${up.map((n) => `<li>${name(n)}</li>`).join("")}</ul>`
    : "";

  await resend.emails.send({
    from: EMAIL_FROM,
    replyTo: EMAIL_REPLY_TO,
    to: ["admin@theworkvilla.com"],
    subject: `Door alert — ${parts.join(", ")}`,
    html: `<div style="font-family:sans-serif;max-width:640px;margin:0 auto;padding:24px;">${downHtml}${upHtml}</div>`,
  });
}
