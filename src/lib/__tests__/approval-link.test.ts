import { describe, it, expect } from "vitest";
import { approvalLink, findLinked } from "@/lib/approval-link";
import { REQUEST_KINDS } from "@/lib/my-requests";

const ID = "00000000-0000-4000-8000-000000000001";

describe("approval links", () => {
  it("links to the row id, so the link works on either tab", () => {
    expect(approvalLink("https://x.test", { id: `vendor_bill-${ID}`, kind: "vendor_bill" })).toBe(`https://x.test/approvals?item=${ID}`);
  });
  it("finds the linked request, or nothing", () => {
    const items = [{ id: `refund-${ID}`, kind: "refund" }];
    expect(findLinked(items, ID)).toBe(items[0]);
    expect(findLinked(items, "other")).toBeNull();
    expect(findLinked(items, null)).toBeNull();
  });
});

describe("lapsed requests", () => {
  it("knows how every kind the expiry closes looks afterwards", () => {
    const without = REQUEST_KINDS.filter((k) => !k.lapsed).map((k) => k.kind).sort();
    expect(without).toEqual(["deposit_refund", "deposit_waiver", "special_clause"]);
  });
});
