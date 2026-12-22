import { describe, expect, it } from "vitest";
import { proposalHeldDeposits, type HeldDepositContract, type HeldDepositProposal } from "../proposal-held-deposit";
import { buildDepositBreakdown } from "../deposit-breakdown";

const proposal: HeldDepositProposal = {
  id: "p1", proposal_number: "PROP-1", security_deposit_amount: 105000,
  deposit_payment_status: "paid", deposit_payment_amount: 95000, deposit_claimed_by_contract_id: null,
};
const contract = (over: Partial<HeldDepositContract> = {}): HeldDepositContract => ({
  id: "c1", status: "accepted", proposal_id: "p1", deposit_payment_status: "not_required", ...over,
});
const run = (contracts: HeldDepositContract[], p: Partial<HeldDepositProposal> = {}, extra: { parts?: number[]; refunded?: boolean } = {}) =>
  proposalHeldDeposits({
    contracts,
    proposals: [{ ...proposal, ...p }],
    paidParts: (extra.parts ?? []).map((amount) => ({ proposal_id: "p1", amount, paid_amount: amount })),
    refundedProposalIds: new Set(extra.refunded ? ["p1"] : []),
  });

describe("proposalHeldDeposits", () => {
  it("counts a deposit paid on a proposal whose contract is not activated", () => {
    expect(run([contract()])).toEqual([{ proposal_id: "p1", proposal_number: "PROP-1", contract_id: "c1", amount: 95000 }]);
  });

  it("counts part receipts while the deposit is still pending", () => {
    expect(run([contract()], { deposit_payment_status: "pending", deposit_payment_amount: null }, { parts: [10000, 40000] })[0].amount).toBe(50000);
  });

  it("counts nothing when no money has arrived", () => {
    expect(run([contract()], { deposit_payment_status: "pending", deposit_payment_amount: null })).toEqual([]);
  });

  it("does not count money a contract already records", () => {
    expect(run([contract({ status: "active", deposit_payment_status: "paid" })])).toEqual([]);
  });

  it("counts parts held by a contract activated before the deposit was complete", () => {
    const held = run(
      [contract({ status: "active", deposit_payment_status: "pending" })],
      { deposit_payment_status: "pending", deposit_claimed_by_contract_id: "c1" },
      { parts: [60000] },
    );
    expect(held[0].amount).toBe(60000);
  });

  it.each(["renewed", "expired", "terminated"])("leaves a %s contract's proposal money alone", (status) => {
    expect(run([contract({ status })])).toEqual([]);
  });

  it("does not count money returned to the customer", () => {
    expect(run([contract()], {}, { refunded: true })).toEqual([]);
  });

  it("counts one proposal once even with two draft contracts", () => {
    expect(run([contract(), contract({ id: "c2", status: "draft" })])).toHaveLength(1);
  });
});

describe("buildDepositBreakdown with money still on a proposal", () => {
  it("shows it as held and leaves only the balance to pay", () => {
    const b = buildDepositBreakdown({
      contracts: [], excludedIds: new Set(), requiredFor: () => 0, paidTopups: [], committed: 0, available: 0,
      onProposal: [{ proposal_number: "PROP-1", amount: 95000 }],
    });
    expect(b.held).toEqual([{ label: "Deposit received — PROP-1", amount: 95000, kind: "component" }]);
    expect(b.available).toBe(95000);
  });
});
