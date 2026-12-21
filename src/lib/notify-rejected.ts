import { createNotification } from "@/lib/in-app-notifications";

export interface RejectNoticeParams {
  /** Who asked. Null/undefined (e.g. a cron-made row) means nobody to tell. */
  requesterId: string | null | undefined;
  /** Who acted. The requester is not told about their own action. */
  actorId: string | null | undefined;
  actorName: string | null | undefined;
  /** What was asked for, e.g. "Material request". */
  thing: string;
  /** Number or name the requester will recognise, e.g. "MR-0123". */
  reference: string;
  reason: string | null | undefined;
  /** Past tense of what happened: "rejected" (default), "sent back", "put on hold". */
  verb?: string;
  /** What the requester can do now. */
  nextStep?: string;
  type: string;
  url: string;
  entityType: string;
  entityId: string;
}

/** Builds the notice text. Reads well for a person's reject and for an automatic expiry reason. */
export function rejectNoticeText(p: Pick<RejectNoticeParams, "actorName" | "thing" | "reference" | "reason" | "verb" | "nextStep">) {
  const verb = p.verb ?? "rejected";
  const who = p.actorName?.trim() || "An approver";
  const reason = p.reason?.trim();
  const next = p.nextStep ?? "You can raise it again.";
  // "rejected it", but "sent it back" / "put it on hold".
  const [head, ...tail] = verb.split(" ");
  const did = [head, "it", ...tail].join(" ");
  return {
    title: `${p.thing} ${verb} — ${p.reference}`,
    body: (reason ? `${who} ${did}: "${reason}". ${next}` : `${who} ${did}. ${next}`).trim(),
  };
}

/**
 * Tells the person who asked that their request was rejected (or sent back), with the
 * reason and a link. Never throws: a failed notice must not fail the reject itself.
 */
export async function notifyRequesterRejected(p: RejectNoticeParams): Promise<void> {
  if (!p.requesterId || p.requesterId === p.actorId) return;
  try {
    const { title, body } = rejectNoticeText(p);
    await createNotification({
      userId: p.requesterId,
      type: p.type,
      title,
      body,
      url: p.url,
      entityType: p.entityType,
      entityId: p.entityId,
    });
  } catch (err) {
    console.error(`[notify-rejected] ${p.type} notice failed:`, err instanceof Error ? err.message : "unknown");
  }
}
