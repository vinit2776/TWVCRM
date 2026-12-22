import { describe, expect, it } from "vitest";
import { buildRecipients, findSilentCentres, parseReminderMode } from "../consumption-reminder";

const now = new Date("2026-11-30T04:00:00Z");
const day = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();

describe("parseReminderMode", () => {
  it("defaults to dry_run for unset or unknown values", () => {
    expect(parseReminderMode(undefined)).toBe("dry_run");
    expect(parseReminderMode("LIVE")).toBe("dry_run");
    expect(parseReminderMode("live")).toBe("live");
    expect(parseReminderMode("off")).toBe("off");
  });
});

describe("findSilentCentres", () => {
  it("flags never-logged and 14+ day gaps, not recent ones", () => {
    const r = findSilentCentres(
      [
        { locationId: "a", name: "A", lastLoggedAt: day(2) },
        { locationId: "b", name: "B", lastLoggedAt: day(14) },
        { locationId: "c", name: "C", lastLoggedAt: day(13) },
        { locationId: "d", name: "D", lastLoggedAt: null },
        { locationId: "e", name: "E", lastLoggedAt: day(157) },
      ],
      now,
    );
    expect(r.map((c) => c.name)).toEqual(["D", "E", "B"]);
    expect(r[0].daysSince).toBeNull();
  });
});

describe("buildRecipients", () => {
  const silent = findSilentCentres(
    [
      { locationId: "a", name: "A", lastLoggedAt: null },
      { locationId: "b", name: "B", lastLoggedAt: day(20) },
      { locationId: "c", name: "C", lastLoggedAt: day(1) },
    ],
    now,
  );
  it("gives each person one entry listing only silent centres they are assigned to", () => {
    const r = buildRecipients(
      [
        { userId: "u1", email: "u1@x.test", fullName: "U1", locationId: "a" },
        { userId: "u1", email: "u1@x.test", fullName: "U1", locationId: "b" },
        { userId: "u1", email: "u1@x.test", fullName: "U1", locationId: "c" },
        { userId: "u2", email: "u2@x.test", fullName: "U2", locationId: "b" },
        { userId: "u3", email: null, fullName: "U3", locationId: "a" },
      ],
      silent,
    );
    expect(r).toHaveLength(2);
    expect(r.find((x) => x.userId === "u1")?.centres.map((c) => c.name)).toEqual(["A", "B"]);
    expect(r.find((x) => x.userId === "u2")?.centres.map((c) => c.name)).toEqual(["B"]);
  });
  it("returns nobody when no centre is silent", () => {
    expect(buildRecipients([{ userId: "u1", email: "u1@x.test", fullName: null, locationId: "c" }], silent)).toEqual([]);
  });
});
