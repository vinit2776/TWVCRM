import { describe, it, expect } from "vitest";
import { canApproveTransfer, canRejectTransfer, previewTransfer } from "@/lib/deposit-transfer";
import { buildDepositBreakdown } from "@/lib/deposit-breakdown";

describe("deposit transfer rules", () => {
  it("lets an admin approve only someone else's request", () => {
    expect(canApproveTransfer("admin", "a", "b")).toBe(true);
    expect(canApproveTransfer("admin", "a", "a")).toBe(false);
    expect(canApproveTransfer("manager", "a", "b")).toBe(false);
  });

  it("lets the requester withdraw their own request", () => {
    expect(canRejectTransfer("accounts", "a", "a")).toBe(true);
    expect(canRejectTransfer("accounts", "a", "b")).toBe(false);
  });

  it("shows both shortfalls when a split leaves each side short", () => {
    const p = previewTransfer({ required: 33112, available: 52000 }, { required: 33112, available: 0 }, 26000);
    expect(p.from).toEqual({ available: 26000, shortfall: 7112 });
    expect(p.to).toEqual({ available: 26000, shortfall: 7112 });
  });

  it("explains transfers in the breakdown without double-counting the reserved part", () => {
    const b = buildDepositBreakdown({
      contracts: [], excludedIds: new Set(), requiredFor: () => 0, paidTopups: [],
      committed: 15000, transfers: { in: 5000, out: 8000, reserved: 10000 }, available: 0,
    });
    expect(b.held.map((l) => [l.label, l.amount])).toEqual([
      ["Deposit transferred in", 5000],
      ["Deposit transferred out", -8000],
      ["Reserved for a transfer awaiting approval", -10000],
      ["Already applied to other dues", -5000],
    ]);
  });
});
