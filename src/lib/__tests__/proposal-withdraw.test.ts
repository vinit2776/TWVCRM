import { describe, it, expect } from "vitest";
import { canWithdrawProposal, moneyReceived, withdrawBlockedReason } from "@/lib/proposal-withdraw";

describe("withdrawBlockedReason", () => {
  it("allows an accepted proposal with no contract", () => {
    expect(withdrawBlockedReason({ status: "accepted", contracts: [] })).toBeNull();
  });

  it("allows it when the only contract is terminated (PROP-0222 / TWV-C-0177)", () => {
    expect(withdrawBlockedReason({ status: "accepted", contracts: [{ contract_number: "TWV-C-0177", status: "terminated" }] })).toBeNull();
  });

  it("blocks while a contract is live or still a draft", () => {
    expect(withdrawBlockedReason({ status: "accepted", contracts: [{ contract_number: "TWV-C-1", status: "active" }] })).toMatch(/TWV-C-1/);
    expect(withdrawBlockedReason({ status: "accepted", contracts: [{ contract_number: "TWV-C-2", status: "draft" }] })).toMatch(/still a draft/);
  });

  it("never withdraws twice or a superseded proposal", () => {
    expect(withdrawBlockedReason({ status: "withdrawn", contracts: [] })).toMatch(/already withdrawn/);
    expect(withdrawBlockedReason({ status: "superseded", contracts: [] })).toMatch(/revision/);
  });
});

describe("moneyReceived", () => {
  it("is zero when nothing was paid", () => {
    expect(moneyReceived({ deposit_payment_status: "pending", payment_status: "pending" })).toBe(0);
  });

  it("adds a paid deposit and a paid first invoice without double counting", () => {
    expect(moneyReceived({
      deposit_payment_status: "paid", deposit_payment_amount: 75000, deposit_parts_paid: 75000,
      payment_status: "paid", payment_amount: 20000, first_invoice_paid: 20000,
    })).toBe(95000);
  });

  it("counts deposit parts already paid", () => {
    expect(moneyReceived({ deposit_payment_status: "pending", deposit_parts_paid: 40000 })).toBe(40000);
  });
});

describe("canWithdrawProposal", () => {
  it("lets admin, manager and sales rep withdraw, nobody else", () => {
    expect(["admin", "manager", "sales_rep"].every(canWithdrawProposal)).toBe(true);
    expect(canWithdrawProposal("accounts")).toBe(false);
    expect(canWithdrawProposal(null)).toBe(false);
  });
});
