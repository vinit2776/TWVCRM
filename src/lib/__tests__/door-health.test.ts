import { describe, it, expect } from "vitest";
import { nextHealth, doorState, OFFLINE_AFTER_FAILURES } from "../door-health";

const t0 = new Date("2026-12-10T10:00:00Z");

describe("nextHealth", () => {
  it("a single miss is not offline and sends nothing", () => {
    const r = nextHealth({}, false, "timeout", t0);
    expect(r.patch.consecutive_failures).toBe(1);
    expect(r.patch.offline_since).toBeNull();
    expect(r.alertDown).toBe(false);
  });

  it("the third miss marks offline, alerts once, and starts the outage clock", () => {
    const r = nextHealth({ consecutive_failures: OFFLINE_AFTER_FAILURES - 1 }, false, "timeout", t0);
    expect(r.alertDown).toBe(true);
    expect(r.patch.offline_since).toBe(t0.toISOString());
    expect(r.patch.offline_alert_sent_at).toBe(t0.toISOString());
  });

  it("a later miss keeps the original offline_since and does not alert again", () => {
    const prev = { consecutive_failures: 5, offline_since: "2026-12-10T09:00:00Z", offline_alert_sent_at: "2026-12-10T09:10:00Z" };
    const r = nextHealth(prev, false, "timeout", t0);
    expect(r.alertDown).toBe(false);
    expect(r.patch.offline_since).toBe("2026-12-10T09:00:00Z");
    expect(r.patch).not.toHaveProperty("offline_alert_sent_at");
  });

  it("a recovery after an alert sends the back-online email and clears the outage", () => {
    const r = nextHealth({ consecutive_failures: 9, offline_since: "x", offline_alert_sent_at: "y" }, true, null, t0);
    expect(r.alertUp).toBe(true);
    expect(r.patch).toMatchObject({ consecutive_failures: 0, offline_since: null, offline_alert_sent_at: null, last_ping_success: true });
  });

  it("a recovery with no earlier alert sends nothing", () => {
    expect(nextHealth({ consecutive_failures: 1 }, true, null, t0).alertUp).toBe(false);
  });

  it("truncates a long error", () => {
    const r = nextHealth({}, false, "x".repeat(1000), t0);
    expect((r.patch.last_error as string).length).toBe(300);
  });
});

describe("doorState", () => {
  it("offline when offline_since is set", () => {
    expect(doorState({ offline_since: "2026-12-10T09:00:00Z" }, t0)).toBe("offline");
  });
  it("online when the last reach is recent", () => {
    expect(doorState({ last_ping_at: "2026-12-10T09:55:00Z", last_ping_success: true }, t0)).toBe("online");
  });
  it("offline when the last good reach is stale", () => {
    expect(doorState({ last_ping_at: "2026-12-10T09:00:00Z", last_ping_success: true }, t0)).toBe("offline");
  });
  it("one failed poll is still online", () => {
    expect(doorState({ last_ping_at: "2026-12-10T09:58:00Z", last_ping_success: false, consecutive_failures: 1 }, t0)).toBe("online");
  });
  it("unknown before any poll", () => {
    expect(doorState({}, t0)).toBe("unknown");
  });
});
