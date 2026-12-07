import { describe, it, expect, vi } from "vitest";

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
