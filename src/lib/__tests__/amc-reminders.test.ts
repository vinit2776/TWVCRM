import { describe, expect, it } from "vitest";
import { planReminders } from "@/lib/procurement/amc-reminders";

const po = (over: Record<string, unknown> = {}) => ({
  id: "po1", po_number: "PO-1", po_type: "service", status: "ordered",
  amc_start_date: "2026-04-01", amc_end_date: "2027-03-31", billing_cycle: "half_yearly",
  cycle_count: 2, opening_cycles: 0, amc_visits_covered: 2, ...over,
}) as never;
const plan = (today: string, reports: Array<{ id: string; created_at: string }> = [], bills: never[] = [], uploads: never[] = []) =>
  planReminders([{ po: po(), reports, bills }], uploads, today, new Date(`${today}T06:00:00Z`));

describe("planReminders", () => {
  it("says nothing mid-cycle", () => {
    expect(plan("2026-06-01")).toEqual([]);
  });
  it("warns a week before a cycle ends", () => {
    const r = plan("2026-09-25");
    expect(r.map((x) => x.title)).toEqual(["AMC report due soon"]);
    expect(r[0].body).toContain("in 5 days");
  });
  it("chases once overdue, then again", () => {
    expect(plan("2026-10-03").map((x) => x.title)).toEqual(["AMC report overdue"]);
    expect(plan("2026-10-20").map((x) => x.title)).toEqual(["AMC report still overdue"]);
  });
  it("does not chase a contract that cannot take reports", () => {
    expect(planReminders([{ po: po({ status: "pending" }), reports: [], bills: [] }], [], "2026-10-03", new Date())).toEqual([]);
  });
  it("chases an invoice after its report waits three days", () => {
    const reports = [{ id: "r1", created_at: "2026-10-01T05:00:00Z" }];
    expect(plan("2026-10-02", reports).some((x) => x.title === "AMC invoice to upload")).toBe(false);
    expect(plan("2026-10-05", reports).some((x) => x.title === "AMC invoice to upload")).toBe(true);
  });
  it("chases a vendor upload after a day", () => {
    const up = [{ id: "u1", created_at: "2026-10-01T05:00:00Z", asset_label: "HVAC-1" }] as never;
    expect(plan("2026-10-01", [], [], up).some((x) => x.title === "Vendor upload to check")).toBe(false);
    expect(plan("2026-10-03", [], [], up).some((x) => x.title === "Vendor upload to check")).toBe(true);
  });
});
