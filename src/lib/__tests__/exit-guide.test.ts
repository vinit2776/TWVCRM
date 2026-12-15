import { describe, it, expect } from "vitest";
import { daysWaiting, exitGuide, refundBlockers, stepOpenedAt, stepOwnerRoles, type ExitGuideFacts } from "@/lib/exit-guide";
import { splitRelease } from "@/lib/exit-settlement";
import { buildDepositBreakdown } from "@/lib/deposit-breakdown";

const facts: ExitGuideFacts = {
  exitStatus: "completed", lastDay: "2026-12-31", lastDayArrived: true,
  salesCleared: true, claimsSubmitted: true, claimsReturned: false, claimsApproved: true,
  approvedClaimsTotal: 10000, customerInformed: true, damageInvoiceRaised: true,
  unpaidInvoices: 0, unbilledUsage: 0, releasable: 33200, settlement: null,
};
const currents = (f: Partial<ExitGuideFacts>) => exitGuide({ ...facts, ...f }).filter((s) => s.state === "current").map((s) => s.key);
const sent = { status: "pending_approval", refund_amount: 33200, transfer_amount: 0, kept_amount: 0, owed_amount: 0 };

describe("exitGuide", () => {
  it("runs sales clearance while the exit is in notice, the floor only once it's completed", () => {
    expect(currents({ exitStatus: "in_notice", salesCleared: false, claimsSubmitted: false, claimsApproved: false })).toEqual(["complete", "sales"]);
  });

  it("runs sales and floor side by side once completed", () => {
    expect(currents({ salesCleared: false, claimsSubmitted: false, claimsApproved: false })).toEqual(["sales", "inspect"]);
  });

  it("goes floor → manager → accounts → refund", () => {
    expect(currents({ claimsApproved: false })).toEqual(["verify"]);
    expect(currents({ customerInformed: false, damageInvoiceRaised: false })).toEqual(["accounts"]);
    expect(currents({})).toEqual(["refund"]);
    expect(currents({ settlement: sent })).toEqual(["refund"]);
  });

  it("sends the floor back when the manager returns the claims", () => {
    expect(currents({ claimsReturned: true, claimsApproved: false })).toEqual(["inspect"]);
  });

  it("needs no invoice when there are no claims, but still needs dues cleared", () => {
    expect(currents({ approvedClaimsTotal: 0, customerInformed: false, damageInvoiceRaised: false })).toEqual(["refund"]);
    expect(currents({ approvedClaimsTotal: 0, unpaidInvoices: 11800 })).toEqual(["accounts"]);
  });

  it("holds the refund until sales has cleared, even when accounts is done", () => {
    expect(currents({ salesCleared: false })).toEqual(["sales"]);
  });

  it("tells accounts what to do next, in order", () => {
    const help = (f: Partial<ExitGuideFacts>) => exitGuide({ ...facts, ...f }).find((s) => s.key === "accounts")?.help;
    expect(help({ customerInformed: false, damageInvoiceRaised: false })).toMatch(/Tell the customer/);
    expect(help({ damageInvoiceRaised: false })).toMatch(/Raise the GST invoice/);
    expect(help({ unpaidInvoices: 11800 })).toMatch(/use the deposit/);
  });

  it("ticks every step once paid, and still says what to do next", () => {
    const steps = exitGuide({ ...facts, settlement: { ...sent, status: "paid", kept_amount: 1000 } });
    expect(steps.every((s) => s.state === "done")).toBe(true);
    expect(steps.at(-1)).toMatchObject({ showHelp: true, help: expect.stringContaining("Apply pooled deposit") });
  });

  it("says why there's nothing to refund", () => {
    const step = exitGuide({ ...facts, releasable: 0 }).find((s) => s.key === "refund");
    expect(step?.help).toMatch(/Nothing is left to refund/);
  });

  it("goes back to the refund step when the admin returns it", () => {
    const step = exitGuide({ ...facts, settlement: { ...sent, status: "returned" } }).find((s) => s.key === "refund");
    expect(step).toMatchObject({ state: "current", help: expect.stringContaining("returned") });
  });
});

describe("refundBlockers", () => {
  const ok = {
    exitStatus: "completed", salesCleared: true, claimsSubmitted: true, claimsReturned: false, claimsApproved: true,
    approvedClaimsTotal: 10000, customerInformed: true, damageInvoiceRaised: true, unpaidInvoices: 0, unbilledUsage: 0, hasLiveSettlement: false,
  };
  it("lets a finished exit through", () => {
    expect(refundBlockers(ok)).toEqual([]);
  });
  it("names each step still open", () => {
    expect(refundBlockers({ ...ok, salesCleared: false })).toEqual(["Sales hasn't given clearance yet."]);
    expect(refundBlockers({ ...ok, claimsApproved: false })).toEqual(["A manager hasn't approved the claims yet."]);
    expect(refundBlockers({ ...ok, damageInvoiceRaised: false })).toEqual(["Accounts hasn't raised the GST invoice for the claims."]);
    expect(refundBlockers({ ...ok, approvedClaimsTotal: 0, customerInformed: false, damageInvoiceRaised: false })).toEqual([]);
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

describe("who an open step waits on", () => {
  it("names the main owner first, so each role's count is its own work", () => {
    expect(stepOwnerRoles("inspect", null)[0]).toBe("floor_manager");
    expect(stepOwnerRoles("verify", null)[0]).toBe("manager");
    expect(stepOwnerRoles("accounts", null)[0]).toBe("accounts");
    expect(stepOwnerRoles("refund", null)[0]).toBe("sales_rep");
    expect(stepOwnerRoles("refund", "pending_approval")).toEqual(["admin"]);
    expect(stepOwnerRoles("refund", "approved")[0]).toBe("accounts");
  });
  it("counts days from when the step became someone's turn", () => {
    const t = { started_at: "2027-01-01T00:00:00Z", completed_at: "2027-01-15T00:00:00Z", claims_returned_at: "2027-01-18T00:00:00Z", claims_submitted_at: null, claims_approved_at: null };
    expect(stepOpenedAt("sales", t)).toBe("2027-01-01T00:00:00Z");
    expect(stepOpenedAt("inspect", t)).toBe("2027-01-18T00:00:00Z");
    expect(daysWaiting("2027-01-18T00:00:00Z", new Date("2027-01-25T12:00:00Z"))).toBe(7);
  });
  it("doesn't count days before the exit was opened, for one opened after the contract ended", () => {
    const t = { started_at: "2026-12-15T07:00:00Z", completed_at: "2026-07-31T00:00:00Z", claims_returned_at: null };
    expect(stepOpenedAt("inspect", t)).toBe("2026-12-15T07:00:00Z");
  });
});
