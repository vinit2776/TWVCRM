import { describe, it, expect } from "vitest";
import {
  depositReceiptFileName, depositReceiptHtml, depositReceiptSubject, tallyCopyText,
  type DepositReceiptFacts,
} from "@/lib/deposit-receipt-email";

const facts: DepositReceiptFacts = {
  kind: "deposit", customerName: "Asha <Rao>", amount: 16500, paidAt: "2026-12-26",
  reference: "pay_X1", proposalNumber: "PROP-0209", contractNumber: "TWV-C-0175",
};

describe("deposit receipt email", () => {
  it("names the proposal for a deposit and the contract for a top-up", () => {
    expect(depositReceiptSubject(facts)).toBe("Security Deposit Receipt — PROP-0209 — The WorkVilla");
    expect(depositReceiptSubject({ ...facts, kind: "topup" })).toContain("TWV-C-0175");
    expect(depositReceiptFileName(facts, "deposits/deposit/1/tally-receipt-2.PDF")).toBe("Security-Deposit-Receipt-PROP-0209.pdf");
  });

  it("escapes the name and the note", () => {
    const html = depositReceiptHtml(facts, "<script>x</script>");
    expect(html).toContain("Asha &lt;Rao&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain("16,500");
  });

  it("leaves out an amount that was never recorded rather than showing zero", () => {
    const html = depositReceiptHtml({ ...facts, amount: null, paidAt: null });
    expect(html).toContain("your security deposit (reference pay_X1)");
    expect(html).not.toContain("₹0");
  });

  it("lists what Tally needs", () => {
    const text = tallyCopyText({
      partyName: "Kultura", amount: 16500, paidAt: null, mode: "razorpay",
      reference: "pay_X1", proposalNumber: "PROP-0209", contractNumber: null,
    });
    expect(text).toContain("Date: not on file");
    expect(text).not.toContain("Contract:");
  });
});
