/**
 * Click with confidence: one plain-words description per important button.
 *
 * The same entry feeds the hover tip, the check box before a big click, and
 * the receipt after it, so the three can never disagree. Only state what the
 * code actually does; where something has not been checked, say so.
 *
 * Size of a click (shown as a coloured dot):
 *   safe  (green) — only changes the CRM, nobody outside is told. Tip only.
 *   tells (amber) — a customer, vendor or IT is told. Check box; "don't show again" allowed.
 *   final (red)   — money moves or it cannot be undone by the person clicking. Check box every time.
 */
export type ClickSize = "safe" | "tells" | "final";

export interface ClickAction {
  /** Stable id, also the key for "don't show again". */
  key: string;
  /** The button's label as people see it. */
  button: string;
  size: ClickSize;
  /** What happens when you press it. */
  does: string;
  /** Who outside the CRM hears about it: customer, vendor, IT, or nobody. */
  whoIsTold: string;
  /** Can it be undone, and how. */
  undo: string;
  /** What comes next after it. */
  next: string;
  /** What finishes the whole piece of work this click is part of. */
  finishes: string;
}

export const CLICK_SIZE_LABELS: Record<ClickSize, string> = {
  safe: "Only changes the CRM",
  tells: "Someone outside is told",
  final: "Money or can't be undone",
};

/**
 * The label shown beside the dot. Amber also covers clicks that can't be undone
 * but tell nobody (decision 1); those must not claim someone outside is told.
 */
export function clickSizeLabel(action: Pick<ClickAction, "size" | "whoIsTold">): string {
  if (action.size === "tells" && action.whoIsTold.trim().toLowerCase().startsWith("nobody")) {
    return "Can't be undone, tells nobody";
  }
  return CLICK_SIZE_LABELS[action.size];
}

export const CLICK_SIZE_DOT: Record<ClickSize, string> = {
  safe: "bg-green-500",
  tells: "bg-amber-500",
  final: "bg-red-600",
};

/** Sizes that get a check box before the click. Safe clicks get a tip only. */
export function needsCheck(size: ClickSize): boolean {
  return size !== "safe";
}

/** Only amber checks may be switched off by the person; red ones always show. */
export function canSkipCheck(size: ClickSize): boolean {
  return size === "tells";
}

const SKIP_PREFIX = "click-check-skip:";

export function isCheckSkipped(key: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(SKIP_PREFIX + key) === "1";
  } catch {
    return false;
  }
}

export function setCheckSkipped(key: string, skip: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (skip) window.localStorage.setItem(SKIP_PREFIX + key, "1");
    else window.localStorage.removeItem(SKIP_PREFIX + key);
  } catch {
    // Private mode or storage full: the check simply keeps showing.
  }
}
