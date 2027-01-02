import { describe, expect, it } from "vitest";
import { dueState, isDueToday, sectionTickets, teamOf, type ListTicket } from "@/lib/facility-list";

// 2 Jan 2027, 12:00 IST.
const NOW = Date.parse("2027-01-02T06:30:00Z");
const t = (over: Partial<ListTicket> & { id?: string } = {}) => ({
  id: "x",
  status: "in_progress",
  priority: "medium",
  reported_at: "2026-12-01T06:00:00Z",
  sla_target_at: "2027-01-03T06:00:00Z",
  ...over,
});

describe("dueState", () => {
  it("counts IST calendar days, not 24-hour blocks", () => {
    // 11:30 pm IST on 1 Jan is "yesterday".
    expect(dueState(t({ sla_target_at: "2027-01-01T18:00:00Z" }), NOW)).toEqual({ kind: "late", days: 1 });
    // 00:30 IST today has passed, but is still today.
    expect(dueState(t({ sla_target_at: "2027-01-01T19:00:00Z" }), NOW)).toEqual({ kind: "late", days: 0 });
    expect(isDueToday(t({ sla_target_at: "2027-01-02T12:00:00Z" }), NOW)).toBe(true);
    expect(dueState(t({ sla_target_at: null }), NOW)).toEqual({ kind: "none" });
  });
});

describe("sectionTickets", () => {
  const tickets = [
    t({ id: "done-today", status: "resolved", reported_at: "2027-01-02T04:00:00Z" }),
    t({ id: "done-before", status: "resolved" }),
    t({ id: "old-high", priority: "high", sla_target_at: "2026-07-01T06:00:00Z" }),
    t({ id: "urgent", priority: "critical", sla_target_at: "2026-12-31T06:00:00Z" }),
    t({ id: "late", sla_target_at: "2026-12-18T06:00:00Z" }),
    t({ id: "thirty", sla_target_at: "2026-12-03T06:00:00Z" }),
    t({ id: "thirty-one", sla_target_at: "2026-12-02T06:00:00Z" }),
    t({ id: "soon", sla_target_at: "2027-01-04T06:00:00Z" }),
    t({ id: "later", sla_target_at: "2027-01-12T06:00:00Z" }),
    t({ id: "no-target", sla_target_at: null }),
  ];
  const s = sectionTickets(tickets, NOW);
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

  it("puts each open ticket in exactly one section", () => {
    expect(ids(s.today)).toEqual(["done-today"]);
    expect(ids(s.urgent)).toEqual(["urgent"]);
    expect(ids(s.recentlyLate)).toEqual(["late", "thirty"]);
    expect(ids(s.soon)).toEqual(["soon"]);
    expect(ids(s.later)).toEqual(["later", "no-target"]);
    expect(ids(s.old)).toEqual(["old-high", "thirty-one"]);
  });
});

describe("teamOf", () => {
  it("follows the assignee's role", () => {
    expect(teamOf(t())).toBe("unclaimed");
    expect(teamOf(t({ assigned_to: "u", assignee: { role: "it_technician" } }))).toBe("it");
    expect(teamOf(t({ assigned_to: "u", assignee: { role: "admin" } }))).toBe("management");
    expect(teamOf(t({ assigned_to: "u", assignee: { role: "coordinator" } }))).toBe("others");
  });
});
