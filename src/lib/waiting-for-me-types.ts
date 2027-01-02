/**
 * Shape of the "what is waiting for me" list. Client-safe: no server imports,
 * so the hook, the bell, the sidebar and the approvals page can all share it.
 */

/** An approval is late once it has waited this long, unless its kind sets a shorter deadline. */
export const LATE_AFTER_MS = 24 * 60 * 60 * 1000;

/** One request the approvals page can send to decide an item without leaving the list. */
export interface DecisionRequest {
  method: "PATCH" | "POST" | "DELETE";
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
  /**
   * Approving needs one more choice first. "payment_batch": vendor bills must
   * be given a pay batch (immediate, 15th or 25th), sent as batch_type.
   */
  pick?: "payment_batch";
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
  /** Why it was asked, in the requester's words. Null when they gave none. */
  purpose?: string | null;
  /** Who asked. */
  requested_by?: string | null;
  /** Money involved, in rupees, when there is one. */
  amount?: number | null;
  /** A date it must be decided or paid by (YYYY-MM-DD), when there is one. */
  due_date?: string | null;
  /** A customer, client or landlord is held up until this is decided. */
  someone_waiting?: boolean;
  /** Short labelled facts shown on the card, e.g. Vendor, Location, PO. */
  facts?: { label: string; value: string }[];
  /** What exactly is asked for, first few lines. */
  lines?: { name: string; qty?: string; amount?: number | null }[];
  /** How many lines there are in all (lines may be cut short). */
  line_count?: number;
  /** Something the approver should know before deciding, e.g. "Bill is 12% over the PO". */
  warning?: string | null;
  /**
   * Set by kinds whose facts alone are enough to decide (rent for a month,
   * a landlord's electricity bill). Otherwise a purpose or item lines are needed.
   */
  self_explaining?: boolean;
  /** For a held item: the request that lifts the hold and returns it to the list. */
  lift_hold?: DecisionRequest;
  /**
   * For a held item: the request that cancels it for good. The typed reason is
   * sent as `reason` (required). Admin only.
   */
  cancel?: DecisionRequest;
  /**
   * When the expiry clock started (ISO): the kind's own "sent for approval"
   * column, falling back to created_at. Restarts when a request is resubmitted.
   */
  clock_at?: string;
  /** clock_at + 14 days. Null for kinds that never lapse, and while pinned. */
  expires_at?: string | null;
  /** Kinds with their own short deadline (comps, voucher replacements, OTP waivers) never lapse after 14 days. */
  never_expires?: boolean;
  /** Set on a request that lapsed undecided (My requests only). */
  lapsed_at?: string;
  /** Someone pinned this so it will not lapse. */
  pinned?: { by_name: string; at: string; note?: string | null } | null;
}

export type ApprovalPriority = "urgent" | "week" | "routine" | "old";

export const PRIORITY_LABELS: Record<ApprovalPriority, string> = {
  urgent: "Urgent",
  week: "This week",
  routine: "Routine",
  old: "Over 60 days old",
};

export const PRIORITY_HINTS: Record<ApprovalPriority, string> = {
  urgent: "someone outside is waiting, a due date has passed, or the amount is large",
  week: "asked in the last 7 days",
  routine: "asked 7 to 60 days ago",
  old: "probably handled another way or no longer needed",
};

/** Amounts at or above this are always urgent. */
export const LARGE_AMOUNT = 50_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Owner-agreed order: a customer or landlord who is waiting keeps an item
 * urgent however old it is. Anything else past 60 days is folded away as old,
 * because most of those were settled offline. Then a passed due date or a large
 * amount makes it urgent, and the rest is split by age.
 */
export function priorityOf(
  item: Pick<WaitingItem, "created_at" | "someone_waiting" | "amount" | "due_date">,
  now = Date.now(),
): ApprovalPriority {
  const age = now - new Date(item.created_at).getTime();
  if (item.someone_waiting) return "urgent";
  if (age > 60 * DAY_MS) return "old";
  if (item.due_date) {
    const due = new Date(`${item.due_date}T23:59:59+05:30`).getTime();
    if (Number.isFinite(due) && due < now) return "urgent";
  }
  if ((item.amount ?? 0) >= LARGE_AMOUNT) return "urgent";
  if (age <= 7 * DAY_MS) return "week";
  return "routine";
}

/** True when the item carries enough on screen to decide without opening it. */
export function canDecideFromList(item: Pick<WaitingItem, "decision" | "purpose" | "lines" | "self_explaining">): boolean {
  if (!item.decision) return false;
  if (item.self_explaining) return true;
  return Boolean(item.purpose?.trim()) || (item.lines?.length ?? 0) > 0;
}

export interface WaitingForMe {
  items: WaitingItem[];
  /** Kinds that could not be read this time; the count may be short by these. */
  failed_kinds: string[];
  /**
   * Paused items (rent put on hold). Kept for reference on the approvals page,
   * but not waiting for anyone, so never counted, badged or chased.
   */
  on_hold?: WaitingItem[];
  /** app_settings.approval_expiry_enabled: while false, the countdown is shown but nothing lapses. */
  expiry_enabled?: boolean;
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
