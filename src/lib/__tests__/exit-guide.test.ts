import { describe, it, expect } from "vitest";
import { exitGuide, type ExitGuideFacts } from "@/lib/exit-guide";
import { splitRelease } from "@/lib/exit-settlement";
import { buildDepositBreakdown } from "@/lib/deposit-breakdown";

const facts: ExitGuideFacts = {
  exitStatus: "completed", lastDay: "2026-12-31", lastDayArrived: true, inspectionDone: true,
  unpaidInvoices: 0, unbilledUsage: 0, releasable: 52000, settlement: null,
};
const current = (f: Partial<ExitGuideFacts>) => exitGuide({ ...facts, ...f }).find((s) => s.state === "current")?.key;
const sent = { status: "pending_approval", refund_amount: 0, transfer_amount: 26000, kept_amount: 26000, owed_amount: 0 };

describe("exitGuide", () => {
  it("points at the first thing not done", () => {
    expect(current({ exitStatus: "in_notice" })).toBe("complete");
    expect(current({ inspectionDone: false })).toBe("inspect");
    expect(current({ unpaidInvoices: 39067 })).toBe("dues");
    expect(current({})).toBe("release");
    expect(current({ settlement: sent })).toBe("approve");
    expect(current({ settlement: { ...sent, status: "approved", refund_amount: 100 } })).toBe("finish");
  });

  it("ticks every step once nothing the CRM tracks is left, and still says what to do next", () => {
    const steps = exitGuide({ ...facts, settlement: { ...sent, status: "closed" } });
    expect(steps.every((s) => s.state === "done")).toBe(true);
    expect(steps.at(-1)).toMatchObject({ showHelp: true, help: expect.stringContaining("Apply pooled deposit") });
  });

  it("goes back to the release step when the admin returns it", () => {
    expect(current({ settlement: { ...sent, status: "returned" } })).toBe("release");
  });

  it("says a second admin is needed only when money moves to another customer", () => {
    const who = (t: number) => exitGuide({ ...facts, settlement: { ...sent, transfer_amount: t } }).find((s) => s.key === "approve")?.who;
    expect(who(26000)).toBe("An admin other than the sender");
    expect(who(0)).toBe("Admin");
  });
});

describe("splitRelease", () => {
  it("splits what is left after charges and keeps the rest", () => {
    expect(splitRelease(52000, 0, 0, 26000)).toEqual({ outcome: "nil", retained: 0, owed: 0, refund: 0, transfer: 26000, kept: 26000 });
    expect(splitRelease(52000, 2000, 30000, 20000)).toEqual({ outcome: "refund", retained: 2000, owed: 0, refund: 30000, transfer: 20000, kept: 0 });
  });
  it("refuses to give out more than is left", () => {
    expect(splitRelease(52000, 2000, 30000, 26000)).toHaveProperty("error");
    expect(splitRelease(1000, 5000, 0, 1)).toHaveProperty("error");
  });
});

describe("deposit breakdown", () => {
  it("explains releases without counting the reserved part twice", () => {
    const b = buildDepositBreakdown({
      contracts: [], excludedIds: new Set(), requiredFor: () => 0, paidTopups: [],
      committed: 15000, transfers: { in: 5000, out: 8000, reserved: 10000, releasedOut: 1000 }, available: 0,
    });
    expect(b.held.map((l) => [l.label, l.amount])).toEqual([
      ["Deposit transferred in", 5000],
      ["Deposit transferred out", -8000],
      ["Reserved for a transfer awaiting approval", -10000],
      ["Refunded or retained at exit", -1000],
      ["Already applied to other dues", -5000],
    ]);
  });
});
