import { describe, expect, it } from "vitest";
import { deriveVoInvoice, type VoInvoiceInput } from "../vo-invoice-status";
import { ageingBucketFor, buildBillingSummary, groupReminderHistory, type SummaryInvoice } from "../vo-billing-summary";

const TODAY = "2026-12-10";
const mk = (id: string, o: Partial<VoInvoiceInput> = {}, hold = false): SummaryInvoice => {
  const input: VoInvoiceInput = { total_amount: 1000, voided_at: null, written_off_at: null, due_date: "2026-12-20", delivered: true, payments: [], ...o };
  return { id, statement_number: `BS-${id}`, due_date: input.due_date, on_hold: hold, state: deriveVoInvoice(input, TODAY) };
};

describe("ageingBucketFor", () => {
  it("buckets by due date", () => {
    expect(ageingBucketFor("2026-12-10", TODAY)).toBe("not_yet_due");
    expect(ageingBucketFor("2026-12-09", TODAY)).toBe("days_1_30");
    expect(ageingBucketFor("2026-11-10", TODAY)).toBe("days_1_30"); // 30 days
    expect(ageingBucketFor("2026-11-09", TODAY)).toBe("days_31_60");
    expect(ageingBucketFor("2026-10-10", TODAY)).toBe("over_60");
    expect(ageingBucketFor(null, TODAY)).toBe("no_due_date");
  });
});

describe("buildBillingSummary", () => {
  const invoices = [
    mk("1", { due_date: "2026-12-20" }),                                        // not yet due 1000
    mk("2", { due_date: "2026-12-01", payments: [{ amount: 400 }] }),           // 1-30, 600 owed
    mk("3", { due_date: "2026-09-01" }),                                        // over 60, 1000
    mk("4", { delivered: false }),                                              // unsent: not aged, not owed
    mk("5", { written_off_at: "2026-12-05T00:00:00Z", written_off_amount: 700, payments: [{ amount: 300 }] }),
    mk("6", { voided_at: "2026-12-05T00:00:00Z" }),                             // cancelled
    mk("7", { payments: [{ amount: 900, tds_amount: 100 }] }),                  // paid
  ];
  const s = buildBillingSummary(invoices, { today: TODAY, creditLimit: 2000 });
  it("tiles follow the status rules", () => {
    expect(s.tiles).toMatchObject({ billed: 6000, received: 1600, tds: 100, outstanding: 2600, overdue: 1600, unsentCount: 1, unsentAmount: 1000, writtenOff: 700 });
  });
  it("ages sent, unpaid invoices only", () => {
    expect(Object.fromEntries(s.ageing.map((b) => [b.key, [b.count, b.amount]]))).toEqual({
      not_yet_due: [1, 1000], days_1_30: [1, 600], days_31_60: [0, 0], over_60: [1, 1000], no_due_date: [0, 0],
    });
  });
  it("credit limit warns when exceeded and is absent without a limit", () => {
    expect(s.credit).toEqual({ limit: 2000, outstanding: 2600, percent: 130, overLimit: true });
    expect(buildBillingSummary(invoices, { today: TODAY, creditLimit: null }).credit).toBeNull();
    expect(buildBillingSummary(invoices, { today: TODAY, creditLimit: 0 }).credit).toBeNull();
  });
  it("counts held and unsent invoices", () => {
    const h = buildBillingSummary([mk("1", {}, true), mk("2", { voided_at: "2026-12-01T00:00:00Z" }, true)], { today: TODAY, creditLimit: null });
    expect(h.hold).toEqual({ onHoldInvoices: 1, unsentInvoices: 0 });
  });
  it("an empty aggregator is all zeros", () => {
    const e = buildBillingSummary([], { today: TODAY, creditLimit: 1000 });
    expect(e.tiles.outstanding).toBe(0);
    expect(e.credit).toMatchObject({ percent: 0, overLimit: false });
  });
});

describe("groupReminderHistory", () => {
  it("one combined email is one history line", () => {
    const base = { stage_label: "Firm reminder", channel: "email", recipient: "a@x.com", status: "sent", error: null, triggered_by: "cron" };
    const g = groupReminderHistory(
      [
        { ...base, billing_statement_id: "a", sent_at: "2026-12-10T04:20:05Z" },
        { ...base, billing_statement_id: "b", sent_at: "2026-12-10T04:20:07Z" },
        { ...base, billing_statement_id: "a", sent_at: "2026-12-03T04:20:00Z" },
        { ...base, channel: "whatsapp", recipient: "+91", billing_statement_id: "a", sent_at: "2026-12-10T04:20:09Z" },
      ],
      new Map([["a", "BS-1"], ["b", "BS-2"]])
    );
    expect(g).toHaveLength(3);
    expect(g[0].invoices.length + g[1].invoices.length).toBeGreaterThanOrEqual(3);
    expect(g.find((x) => x.channel === "email" && x.sent_at.startsWith("2026-12-10"))?.invoices.sort()).toEqual(["BS-1", "BS-2"]);
  });
});
