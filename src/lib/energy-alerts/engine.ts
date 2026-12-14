// The decision engine for energy slot alerts. Pure: no database, no clock, no email.
// It turns a stream of 15-minute readings into "episodes" and says when an email is
// warranted. The point is that a deviation that carries on is ONE episode that is
// notified once, then only on a worsening step or a back-off reminder — never per slot.

export const SLOT_MS = 15 * 60 * 1000;

export type Direction = "both" | "high" | "low";
export type ReminderSchedule = "std" | "4h" | "none";

// Slots (15 min each) after an episode opens at which a reminder may go out. The list
// length is the cap, so a forgotten alert can never become a steady stream.
export const REMINDER_SLOTS: Record<ReminderSchedule, number[]> = {
  std: [8, 24, 96], // 2h, 6h, 24h
  "4h": [16, 32, 48, 64, 80, 96], // every 4h, max 6
  none: [],
};

export const REMINDER_LABELS: Record<ReminderSchedule, string> = {
  std: "after 2h, 6h and 24h (max 3)",
  "4h": "every 4h (max 6)",
  none: "none",
};

// An episode only counts as recovered once usage is back inside the normal range, or past
// it by less than this fraction of the trigger margin — otherwise usage hovering at the
// trigger point would open and close (and email) repeatedly.
export const RECOVER_FRACTION = 0.6;
// A further email for a worsening deviation is allowed at 1x, 2x and 4x the trigger margin.
export const STEP_MULTIPLES = [1, 2, 4] as const;

export interface RuleParams {
  tolerancePct: number;
  minKw: number;
  direction: Direction;
  persistSlots: number;
  recoverSlots: number;
  reminder: ReminderSchedule;
}

export interface OpenEpisode {
  dir: 1 | -1;
  startedMs: number;
  openedMs: number;
  peakDevPct: number; // absolute, in percent
  step: number;
  remindersSent: number;
  calmSlots: number;
  extraKwh: number;
  acked: boolean;
}

export interface EngineState {
  streakSlots: number;
  streakDir: 0 | 1 | -1;
  streakKwh: number;
  episode: OpenEpisode | null;
}

export interface SlotReading {
  tsMs: number; // slot start
  actualKw: number | null;
  typicalKw: number | null; // median, for "x% vs usual" and the extra-energy figure
  // What recent comparable days actually reached around this time. Alerts are judged
  // against these edges; without them both edges fall back to the usual figure.
  lowKw?: number | null;
  highKw?: number | null;
}

export type AlertKind = "opened" | "worse" | "reminder" | "resolved";

export interface AlertEffect {
  kind: AlertKind;
  tsMs: number;
  actualKw: number;
  typicalKw: number;
  lowKw: number; // normal range for this slot
  highKw: number;
  devPct: number; // signed
  extraKwh: number;
}

export interface StepResult {
  state: EngineState;
  effects: AlertEffect[];
  opened: boolean;
  closed: OpenEpisode | null;
}

export function emptyState(): EngineState {
  return { streakSlots: 0, streakDir: 0, streakKwh: 0, episode: null };
}

/** How far past an edge of the normal range a reading must be to count: the tolerance
 *  (percent of that edge) or the kW floor, whichever is larger. */
export function marginKw(edgeKw: number, p: Pick<RuleParams, "tolerancePct" | "minKw">): number {
  return Math.max((edgeKw * p.tolerancePct) / 100, p.minKw);
}

export function stepOf(excessKw: number, margin: number): number {
  if (excessKw >= margin * STEP_MULTIPLES[2]) return 3;
  if (excessKw >= margin * STEP_MULTIPLES[1]) return 2;
  return 1;
}

/** 1 = above the normal range by more than the margin, -1 = below it, 0 = not out (for this rule). */
export function outOfRange(actualKw: number, lowKw: number, highKw: number, p: RuleParams): 1 | -1 | 0 {
  const past = (excess: number, edge: number) => excess >= p.minKw && excess > (edge * p.tolerancePct) / 100;
  if (p.direction !== "low" && past(actualKw - highKw, highKw)) return 1;
  if (p.direction !== "high" && past(lowKw - actualKw, lowKw)) return -1;
  return 0;
}

export function stepSlot(prev: EngineState, slot: SlotReading, p: RuleParams): StepResult {
  const state: EngineState = { ...prev, episode: prev.episode ? { ...prev.episode } : null };
  const none: StepResult = { state, effects: [], opened: false, closed: null };

  // No trustworthy figure for this slot (meter gap, or not enough history to say what is
  // usual). It can break a building streak, but never opens, worsens or closes an episode.
  if (slot.actualKw == null || slot.typicalKw == null || slot.typicalKw <= 0) {
    if (!state.episode) { state.streakSlots = 0; state.streakDir = 0; state.streakKwh = 0; }
    return none;
  }

  const a = slot.actualKw;
  const t = slot.typicalKw;
  const lo = slot.lowKw ?? t;
  const hi = slot.highKw ?? t;
  const diff = a - t;
  const devPct = (diff / t) * 100;
  const sign = outOfRange(a, lo, hi, p);
  // How far past one edge of the range this reading is (negative = inside it).
  const excess = (dir: 1 | -1) => (dir === 1 ? a - hi : lo - a);
  const margin = (dir: 1 | -1) => marginKw(dir === 1 ? hi : lo, p);
  const effects: AlertEffect[] = [];
  const effect = (kind: AlertKind, extraKwh: number): void => {
    effects.push({ kind, tsMs: slot.tsMs, actualKw: a, typicalKw: t, lowKw: lo, highKw: hi, devPct, extraKwh });
  };

  if (!state.episode) {
    if (sign !== 0) {
      if (state.streakDir === sign) state.streakSlots++;
      else { state.streakSlots = 1; state.streakDir = sign; state.streakKwh = 0; }
      state.streakKwh += Math.abs(diff) * 0.25;
    } else {
      state.streakSlots = 0; state.streakDir = 0; state.streakKwh = 0;
    }
    if (sign !== 0 && state.streakSlots >= p.persistSlots) {
      const ep: OpenEpisode = {
        dir: sign,
        startedMs: slot.tsMs - (p.persistSlots - 1) * SLOT_MS,
        openedMs: slot.tsMs,
        peakDevPct: Math.abs(devPct),
        step: stepOf(excess(sign), margin(sign)),
        remindersSent: 0,
        calmSlots: 0,
        extraKwh: state.streakKwh,
        acked: false,
      };
      state.episode = ep;
      state.streakSlots = 0; state.streakDir = 0; state.streakKwh = 0;
      effect("opened", ep.extraKwh);
      return { state, effects, opened: true, closed: null };
    }
    return { state, effects, opened: false, closed: null };
  }

  const ep = state.episode;
  ep.extraKwh += Math.abs(diff) * 0.25;

  const past = excess(ep.dir);
  if (sign === ep.dir) {
    ep.calmSlots = 0;
    ep.peakDevPct = Math.max(ep.peakDevPct, Math.abs(devPct));
    const st = stepOf(past, margin(ep.dir));
    // A worsening step may email even when acknowledged: "I know" does not cover "it got worse".
    if (st > ep.step) { ep.step = st; effect("worse", ep.extraKwh); }
  } else if (past <= 0 || past < margin(ep.dir) * RECOVER_FRACTION) {
    ep.calmSlots++;
  } else {
    ep.calmSlots = 0;
  }

  if (ep.calmSlots >= p.recoverSlots) {
    const closed = ep;
    state.episode = null;
    effect("resolved", closed.extraKwh);
    return { state, effects, opened: false, closed };
  }

  const schedule = REMINDER_SLOTS[p.reminder];
  if (!ep.acked && ep.remindersSent < schedule.length && (slot.tsMs - ep.openedMs) / SLOT_MS >= schedule[ep.remindersSent]) {
    ep.remindersSent++;
    effect("reminder", ep.extraKwh);
  }
  return { state, effects, opened: false, closed: null };
}
