import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/mailer", () => ({ EMAIL_FROM: "x", EMAIL_REPLY_TO: "y", resend: { emails: { send: vi.fn() } } }));

import { applySink, ccForPlan, parseGoLive, runVoReminders } from "@/lib/vo-reminder-send";

const env = { to: ["client@acme.test"], cc: ["boss@twv.test"], subject: "Reminder", html: "<p>Hi</p>" };
const pools = { accounts: ["acc@twv.test"], managerAndAdmin: ["mgr@twv.test"], adminOnly: ["adm@twv.test"], salesAndCoordinator: ["sales@twv.test"] };

describe("applySink", () => {
  it("passes through on production", () => {
    const r = applySink(env, { isProduction: true, sink: "s@x.test" });
    expect(r).toEqual({ blocked: false, envelope: env });
  });
  it("redirects off production, drops cc and prints the intended recipients", () => {
    const r = applySink(env, { isProduction: false, sink: "sink@x.test" });
    if (r.blocked) throw new Error("should not block");
    expect(r.envelope.to).toEqual(["sink@x.test"]);
    expect(r.envelope.cc).toEqual([]);
    expect(r.envelope.subject).toBe("[TEST] Reminder");
    expect(r.envelope.html).toContain("client@acme.test");
    expect(r.envelope.html).toContain("boss@twv.test");
  });
  it("blocks off production when no sink is set", () => {
    expect(applySink(env, { isProduction: false, sink: "  " }).blocked).toBe(true);
    expect(applySink(env, { isProduction: false, sink: undefined }).blocked).toBe(true);
  });
  it("escapes intended recipients in the banner", () => {
    const r = applySink({ ...env, to: ["<b>x</b>@a.test"] }, { isProduction: false, sink: "s@x.test" });
    if (r.blocked) throw new Error("no");
    expect(r.envelope.html).not.toContain("<b>x</b>");
  });
});

describe("ccForPlan", () => {
  it("copies nobody extra at the first stage and never the recipient", () => {
    expect(ccForPlan(0, pools, false, "acc@twv.test")).not.toContain("acc@twv.test");
  });
  it("copies management and sales on later stages", () => {
    const cc = ccForPlan(5, pools, false, "c@x.test");
    expect(cc).toEqual(expect.arrayContaining(["mgr@twv.test", "adm@twv.test", "sales@twv.test"]));
  });
  it("copies no admins or managers before the day-30 stage", () => {
    for (const idx of [2, 3, 4]) {
      const cc = ccForPlan(idx, pools, false, "c@x.test");
      expect(cc).not.toContain("mgr@twv.test");
      expect(cc).not.toContain("adm@twv.test");
    }
  });
  it("a capped backlog first email copies no management or sales", () => {
    const cc = ccForPlan(5, pools, true, "c@x.test");
    expect(cc).not.toContain("mgr@twv.test");
    expect(cc).not.toContain("sales@twv.test");
  });
});

describe("parseGoLive", () => {
  it("normalises a valid date and treats junk or empty as unset", () => {
    expect(parseGoLive("2026-12-10")).toBe("2026-12-10T00:00:00.000Z");
    expect(parseGoLive("soon")).toBeNull();
    expect(parseGoLive("")).toBeNull();
    expect(parseGoLive(null)).toBeNull();
  });
});

describe("runVoReminders mode gate", () => {
  const adminWith = (mode: string | null) => {
    const from = vi.fn((table: string) => {
      if (table === "app_settings") return { select: () => ({ in: async () => ({ data: mode === null ? [] : [{ key: "vo_reminders_mode", value: mode }] }) }) };
      throw new Error(`must not read ${table}`);
    });
    return { from } as never;
  };
  it.each([null, "off", "LIVE ", "on", "true"])("does nothing and reads nothing else for mode %s", async (m) => {
    const r = await runVoReminders(adminWith(m), {});
    expect(r.mode).toBe("off");
    expect(r.parties).toEqual([]);
    expect(r.digestSent).toBe(false);
  });
});

import { manualPlanFor, type VoReminderContext } from "@/lib/vo-reminder-send";
import type { VoReminderRow } from "@/lib/vo-reminder-plan";

const NOW = new Date("2026-12-10T06:00:00Z");
const row = (o: Partial<VoReminderRow> = {}): VoReminderRow => ({
  id: "s1", statement_number: "PI-1", statement_type: "vo_case", due_date: "2026-12-05", balance_due: 1000,
  created_at: "2026-12-20T00:00:00Z", delivered: true, on_hold: false, reminder_count: 0, last_reminder_sent_at: null,
  reminder_enrolled_at: null, case_number: "C-1", client_name: "Acme",
  party: { key: "agg:a1", name: "Partner", heldReason: null }, ...o,
});
const ctx = (rows: VoReminderRow[], goLiveAt: string | null = "2026-12-01T00:00:00Z"): VoReminderContext => ({
  mode: "off", goLiveAt, today: "2026-12-10", now: NOW, plans: [], rows, contact: new Map(), state: new Map(),
});

describe("manualPlanFor", () => {
  // manualPlanFor's stage and stamp lines use daysOverdueFromDueDate, which reads the
  // wall clock rather than ctx.now, so pin the clock to NOW or the dates drift into the past.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); });
  it("sends in any mode and ignores the 48h gap", () => {
    const r = manualPlanFor(ctx([row({ last_reminder_sent_at: "2026-12-10T01:00:00Z", reminder_count: 1 })]), "agg:a1");
    expect("plan" in r && r.plan.decision).toBe("send");
  });
  it("sends a party with only a not-yet-due invoice", () => {
    // Far ahead: a real date here turns "due" once the calendar reaches it.
    const r = manualPlanFor(ctx([row({ due_date: "2099-12-31" })]), "agg:a1");
    expect("plan" in r).toBe(true);
    if ("plan" in r) expect(r.plan.stampIds).toEqual([]);
  });
  it("never sends a party with unsigned backlog", () => {
    const r = manualPlanFor(ctx([row({ created_at: "2026-11-01T00:00:00Z" })]), "agg:a1");
    expect("error" in r && r.status).toBe(409);
  });
  it("is held without a go-live date", () => {
    const r = manualPlanFor(ctx([row()], null), "agg:a1");
    expect("error" in r && r.status).toBe(409);
  });
  it("sends after the backlog invoice is signed off", () => {
    const r = manualPlanFor(ctx([row({ created_at: "2026-11-01T00:00:00Z", reminder_enrolled_at: "2026-12-02T00:00:00Z" })]), "agg:a1");
    expect("plan" in r).toBe(true);
  });
  it("404 for an unknown party and 409 when nothing is delivered", () => {
    expect("error" in manualPlanFor(ctx([row()]), "agg:zzz")).toBe(true);
    const r = manualPlanFor(ctx([row({ delivered: false })]), "agg:a1");
    expect("error" in r && r.status).toBe(409);
  });
});
