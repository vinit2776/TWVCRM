import { describe, it, expect } from "vitest";
import { receiptStoragePath, depositReceiptHref } from "@/lib/deposit-receipt-files";

const base = "https://x.supabase.co/storage/v1/object";

describe("receiptStoragePath", () => {
  it("reads the path out of a public-style URL", () => {
    expect(receiptStoragePath(`${base}/public/crm-documents/deposits/deposit/1/tally-receipt-2.pdf`))
      .toBe("deposits/deposit/1/tally-receipt-2.pdf");
  });
  it("drops the token of a signed URL", () => {
    expect(receiptStoragePath(`${base}/sign/crm-documents/deposits/part/1/r.pdf?token=abc`)).toBe("deposits/part/1/r.pdf");
  });
  it("refuses a URL from anywhere else", () => {
    expect(receiptStoragePath("https://example.com/r.pdf")).toBeNull();
    expect(receiptStoragePath(null)).toBeNull();
  });
  it("points downloads at our own route", () => {
    expect(depositReceiptHref("topup", "abc")).toBe("/api/deposit-receipts/topup/abc");
  });
});
