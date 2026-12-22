import { resend, EMAIL_FROM, EMAIL_REPLY_TO } from "@/lib/mailer";

export type DoorHealthNotice =
  | { kind: "down"; label: string; code: string | null; error: string }
  | { kind: "up"; label: string; code: string | null }
  | { kind: "reset"; label: string; code: string | null }
  | { kind: "at-risk"; label: string; code: string | null; since: string | null };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** One email per cron run covering every door that just went offline or came back. */
export async function sendDoorHealthEmail(notices: DoorHealthNotice[]): Promise<void> {
  const down = notices.filter((n) => n.kind === "down");
  const up = notices.filter((n) => n.kind === "up");
  const reset = notices.filter((n) => n.kind === "reset");
  const atRisk = notices.filter((n) => n.kind === "at-risk");
  if (down.length === 0 && up.length === 0 && reset.length === 0 && atRisk.length === 0) return;

  const name = (n: DoorHealthNotice) => esc(`${n.code ? `${n.code} — ` : ""}${n.label}`);
  const parts: string[] = [];
  if (down.length) parts.push(`${down.length} door${down.length > 1 ? "s" : ""} offline`);
  if (up.length) parts.push(`${up.length} back online`);
  if (reset.length) parts.push(`${reset.length} restarted its log`);
  if (atRisk.length) parts.push(`${atRisk.length} offline over a day`);

  const downHtml = down.length
    ? `<p><strong>Offline for about 15 minutes. The CRM cannot reach:</strong></p><ul>${down
        .map((n) => `<li>${name(n)}<br><span style="color:#6b7280;font-size:12px;">${esc(n.kind === "down" ? n.error : "")}</span></li>`)
        .join("")}</ul>
       <p>Already-enrolled people can still open these doors. New enrollments, revokes and the remote open-door action wait until the door is reachable.</p>`
    : "";
  const upHtml = up.length
    ? `<p><strong>Back online:</strong></p><ul>${up.map((n) => `<li>${name(n)}</li>`).join("")}</ul>`
    : "";

  const resetHtml = reset.length
    ? `<p><strong>Event log restarted:</strong></p><ul>${reset.map((n) => `<li>${name(n)}</li>`).join("")}</ul>
       <p>The door started numbering its events from the beginning (factory reset or firmware upgrade). The CRM noticed and is reading the new events from the start. Events from before the restart are safe in the CRM archive.</p>`
    : "";
  const atRiskHtml = atRisk.length
    ? `<p><strong>Offline for over a day:</strong></p><ul>${atRisk
        .map((n) => `<li>${name(n)}${n.kind === "at-risk" && n.since ? `<br><span style="color:#6b7280;font-size:12px;">since ${esc(n.since)}</span>` : ""}</li>`)
        .join("")}</ul>
       <p>A door keeps only a limited number of events. Until it is reachable the CRM cannot copy them, and the oldest can be overwritten. Please restore power or network at the site.</p>`
    : "";

  await resend.emails.send({
    from: EMAIL_FROM,
    replyTo: EMAIL_REPLY_TO,
    to: ["admin@theworkvilla.com"],
    subject: `Door alert — ${parts.join(", ")}`,
    html: `<div style="font-family:sans-serif;max-width:640px;margin:0 auto;padding:24px;">${downHtml}${atRiskHtml}${resetHtml}${upHtml}</div>`,
  });
}
