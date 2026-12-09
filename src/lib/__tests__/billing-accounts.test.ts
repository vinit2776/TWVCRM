import { describe, expect, it } from "vitest";
import { accountAppearsOnInvoice, pickRule, previewVerdict } from "@/lib/procurement/billing-accounts";

const front = { id: "a1", account_number: "98450 12345", label: "Front desk" };
const sales = { id: "a2", account_number: "BB-7734019", label: "Sales" };
const rule = (account_id: string | null) => ({
  account_id, status: "active", expected_amount: 1000, tolerance_percent: 10, max_auto_approve_amount: 1500, first_bill_id: "b0",
});
const base = { accounts: [front, sales], rules: [rule("a1")], addingAccount: false, amount: 1000 };

describe("account matching", () => {
  it("ignores spacing, dashes, case and the 91 country code", () => {
    expect(accountAppearsOnInvoice("98450 12345", ["+91-9845012345"])).toBe(true);
    expect(accountAppearsOnInvoice("bb 7734019", ["BB-7734019"])).toBe(true);
  });
  it("does not match a partial or very short number", () => {
    expect(accountAppearsOnInvoice("BB-7734019", ["7734019"])).toBe(false);
    expect(accountAppearsOnInvoice("123", ["123"])).toBe(false);
  });
});

describe("pickRule", () => {
  it("never uses a vendor-wide rule", () => {
    expect(pickRule([rule(null)], null)).toBeNull();
    expect(pickRule([rule(null)], "a1")).toBeNull();
    expect(pickRule([rule("a1")], "a1")).not.toBeNull();
  });
  it("ignores paused rules", () => {
    expect(pickRule([{ ...rule("a1"), status: "paused" }], "a1")).toBeNull();
  });
});

describe("previewVerdict", () => {
  it("is auto only for the pre-approved account shown on the invoice", () => {
    expect(previewVerdict({ ...base, accountId: "a1", invoiceNumbers: ["9845012345"] }).kind).toBe("auto");
  });
  it("goes to a person for another account of the same vendor at the same amount", () => {
    expect(previewVerdict({ ...base, accountId: "a2", invoiceNumbers: ["BB-7734019"] }).kind).toBe("manual");
  });
  it("goes to a person when the invoice shows another number or none", () => {
    expect(previewVerdict({ ...base, accountId: "a1", invoiceNumbers: ["BB-7734019"] }).kind).toBe("manual");
    expect(previewVerdict({ ...base, accountId: "a1", invoiceNumbers: [] }).kind).toBe("manual");
  });
  it("goes to a person with no account picked, a new account, or an amount outside limits", () => {
    expect(previewVerdict({ ...base, accountId: null, invoiceNumbers: [] }).kind).toBe("manual");
    expect(previewVerdict({ ...base, accountId: null, addingAccount: true, invoiceNumbers: [] }).kind).toBe("manual");
    expect(previewVerdict({ ...base, accountId: "a1", invoiceNumbers: ["9845012345"], amount: 1400 }).kind).toBe("manual");
  });
  it("holds the bill when the vendor's rule has no account number yet", () => {
    expect(previewVerdict({ ...base, accounts: [], rules: [rule(null)], accountId: null, invoiceNumbers: [] }).kind).toBe("manual");
  });
  it("says nothing for a vendor with no accounts and no rule", () => {
    expect(previewVerdict({ ...base, accounts: [], rules: [], accountId: null, invoiceNumbers: [] }).kind).toBe("none");
  });
});
