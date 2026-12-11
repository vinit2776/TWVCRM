import { describe, it, expect } from "vitest";
import { amcReportState } from "../procurement/amc-report-state";
import { canRecordServiceReport, withoutAmounts } from "../procurement/amc-access";

const po = {
  po_type: "service",
  status: "ordered",
  amc_start_date: "2026-03-30",
  amc_end_date: "2027-03-29",
  billing_cycle: "half_yearly",
  cycle_count: 1,
  opening_cycles: 1,
};
const report = { id: "r1" };

describe("amcReportState", () => {
  it("asks for the half-year still open on a running contract", () => {
    const s = amcReportState(po, [], [], "2026-12-11");
    expect(s?.next).toEqual({ cycle: 2, total: 2, from: "2026-09-30", to: "2027-03-29", started: true, overdueDays: 0 });
    expect(s?.invoiceDue).toBe(false);
  });
  it("counts days overdue once the cycle has ended", () => {
    expect(amcReportState(po, [], [], "2027-04-09")?.next?.overdueDays).toBe(11);
  });
  it("moves to the invoice once the report is in", () => {
    const s = amcReportState(po, [report], [], "2026-12-11");
    expect(s?.next).toBeNull();
    expect(s?.invoiceDue).toBe(true);
  });
  it("tracks a filed invoice and ignores a withdrawn or loose one", () => {
    const bill = { service_report_id: "r1", approval_status: "approved", payment_status: "unpaid" };
    expect(amcReportState(po, [report], [bill], "2026-12-11")?.bill).toBe("payment");
    const dead = [{ ...bill, approval_status: "withdrawn" }, { ...bill, service_report_id: null }];
    expect(amcReportState(po, [report], dead, "2026-12-11")?.invoiceDue).toBe(true);
  });
  it("marks a cycle that has not begun", () => {
    const fresh = { ...po, opening_cycles: 0, cycle_count: 2 };
    expect(amcReportState(fresh, [report], [], "2026-05-01")?.next?.started).toBe(false);
  });
  it("is null when nothing can be filed", () => {
    expect(amcReportState({ ...po, status: "pending" }, [], [], "2026-12-11")).toBeNull();
    expect(amcReportState({ ...po, amc_terminated_at: "2026-10-01" }, [], [], "2026-12-11")).toBeNull();
    expect(amcReportState({ ...po, po_type: "goods" }, [], [], "2026-12-11")).toBeNull();
  });
});

describe("AMC access", () => {
  it("lets four roles file a report", () => {
    expect(["admin", "manager", "office_admin", "floor_manager"].every(canRecordServiceReport)).toBe(true);
    expect(["accounts", "sales_rep", "viewer", "coordinator", null].some(canRecordServiceReport)).toBe(false);
  });
  it("blanks money fields only", () => {
    expect(withoutAmounts({ po_number: "PO-1", total_ordered_amount: 10, unit_cost_per_cycle: 5 }))
      .toEqual({ po_number: "PO-1", total_ordered_amount: null, unit_cost_per_cycle: null });
  });
});
