/**
 * Shape of the "what is waiting for me" list. Client-safe: no server imports,
 * so the hook, the bell, the sidebar and the approvals page can all share it.
 */

/** An approval is late once it has waited this long, unless its kind sets a shorter deadline. */
export const LATE_AFTER_MS = 24 * 60 * 60 * 1000;

/** One request the approvals page can send to decide an item without leaving the list. */
export interface DecisionRequest {
  method: "PATCH" | "POST";
  url: string;
  body?: Record<string, unknown>;
}

/**
 * How to approve (and, where there is one, reject) an item in place. Kinds that
 * need more than a click — a code, a pay date, a line-by-line review — carry no
 * decision and open their own page instead.
 */
export interface WaitingDecision {
  approve: DecisionRequest;
  reject?: {
    request: DecisionRequest;
    /** Button text, e.g. "Reject" or "Send back". */
    label: string;
    /** Body fields the typed reason is written into. Empty: no reason is asked for. */
    reasonKeys: string[];
    /** Fewest characters the route accepts; 0 means the reason may be left blank. */
    minLength: number;
  };
}

export interface WaitingItem {
  /** Unique across kinds, e.g. "refund-<uuid>". */
  id: string;
  /** Stable machine key for the kind, e.g. "refund". */
  kind: string;
  /** What the kind is called on screen, e.g. "Cancellation refund". */
  label: string;
  title: string;
  subtitle: string;
  /** The page where this is decided. */
  link: string;
  /** When it started waiting (ISO). */
  created_at: string;
  /** True for kinds the bell already lets you decide in place. */
  inline: boolean;
  /** Present when this can be approved from the list. */
  decision?: WaitingDecision;
  /** A shorter deadline for kinds where someone is blocked waiting (default: one day). */
  late_after_ms?: number;
}

export interface WaitingForMe {
  items: WaitingItem[];
  /** Kinds that could not be read this time; the count may be short by these. */
  failed_kinds: string[];
}

export function isLate(item: Pick<WaitingItem, "created_at" | "late_after_ms">, now = Date.now()): boolean {
  const t = new Date(item.created_at).getTime();
  return Number.isFinite(t) && now - t > (item.late_after_ms ?? LATE_AFTER_MS);
}

/** "12 min", "3 h" or "2 d": how long something has been waiting, for the nudge. */
export function formatWaited(ms: number): string {
  const mins = Math.max(0, Math.floor(ms / 60000));
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}
