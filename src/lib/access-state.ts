/**
 * Plain-language state of a person on a door, and what is left to do. One place, so every screen
 * says the same thing instead of the internal word "provisioned".
 */
export interface AccessStateInput {
  status: string;
  /** What the door supports. Unknown (omitted) is treated as fingerprint and card both possible. */
  caps?: { fingerprint: boolean; card: boolean } | null;
  /** The person has been through the door at least once. */
  firstAccess?: boolean;
}

export interface AccessState {
  label: string;
  /** What to do next to finish, or null when nothing is left. */
  next: string | null;
  tone: "neutral" | "todo" | "good" | "bad";
}

const CONFIRM = "Ask them to scan at the door once to confirm it works";

export function accessState({ status, caps, firstAccess = false }: AccessStateInput): AccessState {
  const finger = caps ? caps.fingerprint : true;
  const card = caps ? caps.card : true;
  const confirm = firstAccess ? null : CONFIRM;

  switch (status) {
    case "not_issued":
      return { label: "Door access not issued", next: "Issue it from People & Access above", tone: "todo" };
    case "pending":
    case "pending_enrollment":
      return { label: "Not on the door yet", next: "Send them to the door", tone: "todo" };
    case "provisioned":
      if (finger && card) return { label: "On the door, no fingerprint or card yet", next: "Enroll the fingerprint at the reader, or add a card", tone: "todo" };
      if (finger) return { label: "On the door, fingerprint not enrolled", next: "Enroll the fingerprint at the reader", tone: "todo" };
      if (card) return { label: "On the door, no card yet", next: "Issue an NFC card", tone: "todo" };
      return { label: "On the door", next: null, tone: "neutral" };
    case "biometric_enrolled":
      return { label: "Fingerprint enrolled", next: confirm ?? (card ? "Nothing left. A card can be added any time" : null), tone: firstAccess ? "good" : "todo" };
    case "card_enrolled":
      return { label: "Card issued", next: confirm ?? (finger ? "Nothing left. A fingerprint can be added any time" : null), tone: firstAccess ? "good" : "todo" };
    case "fully_enrolled":
      return { label: "Fingerprint and card enrolled", next: confirm, tone: firstAccess ? "good" : "todo" };
    case "blocked":
      return { label: "Blocked", next: "Restore access if this was a mistake", tone: "bad" };
    case "deleted":
      return { label: "Removed from the door", next: null, tone: "neutral" };
    default:
      return { label: status.replace(/_/g, " "), next: null, tone: "neutral" };
  }
}
