import { describe, expect, it } from "vitest";
import { heldDeposit } from "@/lib/deposit-release-queue";

const base = { deposit_payment_status: "paid", deposit_payment_amount: 52000, security_deposit_amount: 52000, deposit_refunded_amount: 0 };

describe("heldDeposit", () => {
  it("is what was paid", () => expect(heldDeposit(base)).toBe(52000));
  it("subtracts refunds already made", () => expect(heldDeposit({ ...base, deposit_refunded_amount: 20000 })).toBe(32000));
  it("falls back to the deposit amount when no payment amount is recorded", () =>
    expect(heldDeposit({ ...base, deposit_payment_amount: null })).toBe(52000));
  it("is zero when unpaid", () => expect(heldDeposit({ ...base, deposit_payment_status: "pending" })).toBe(0));
  it("never goes negative", () => expect(heldDeposit({ ...base, deposit_refunded_amount: 90000 })).toBe(0));
});
