import { describe, expect, it } from "vitest";
import { todoGroup } from "@/lib/procurement/amc-todo";

const state = (over: Record<string, unknown> = {}) => ({
  next: { cycle: 1, total: 2, from: "2026-04-01", to: "2026-09-30", started: true, overdueDays: 0 },
  invoiceDue: false,
  bill: null,
  ...over,
}) as never;

describe("todoGroup", () => {
  it("is null for a contract that cannot take reports", () => {
    expect(todoGroup({ report_state: null }, "admin")).toBeNull();
  });
  it("puts overdue first", () => {
    const s = state({ next: { cycle: 1, total: 2, from: "a", to: "b", started: true, overdueDays: 4 } });
    expect(todoGroup({ report_state: s, breakdowns: [{ cover_status: null }] }, "admin")).toBe("overdue");
  });
  it("lists an open breakdown for everyone", () => {
    expect(todoGroup({ report_state: state(), breakdowns: [{ cover_status: null }] }, "floor_manager")).toBe("breakdown");
  });
  it("leaves cover decisions to deciders", () => {
    const row = { report_state: state({ next: null }), breakdowns: [{ cover_status: "unsure" }] };
    expect(todoGroup(row, "office_admin")).toBe("breakdown");
    expect(todoGroup(row, "floor_manager")).toBeNull();
  });
  it("shows invoice work to the office, not the floor", () => {
    const s = state({ next: null, invoiceDue: true });
    expect(todoGroup({ report_state: s }, "office_admin")).toBe("invoice");
    expect(todoGroup({ report_state: s }, "floor_manager")).toBeNull();
  });
  it("is due once the cycle has started", () => {
    expect(todoGroup({ report_state: state() }, "floor_manager")).toBe("due");
    expect(todoGroup({ report_state: state({ next: { cycle: 2, total: 2, from: "a", to: "b", started: false, overdueDays: 0 } }) }, "admin")).toBeNull();
  });
  it("lists visits without a report after due work and before waiting", () => {
    expect(todoGroup({ report_state: state({ next: null }), visits_without_report: 1 }, "office_admin")).toBe("toadd");
    expect(todoGroup({ report_state: state({ next: null }), visits_without_report: 0 }, "office_admin")).toBeNull();
    expect(todoGroup({ report_state: state({ next: null, bill: "payment" }), visits_without_report: 1 }, "admin")).toBe("toadd");
  });
  it("waits on others when only approval or payment is left", () => {
    expect(todoGroup({ report_state: state({ next: null, bill: "approval" }) }, "admin")).toBe("waiting");
    expect(todoGroup({ report_state: state({ next: null, bill: "payment" }) }, "admin")).toBe("waiting");
  });
});
