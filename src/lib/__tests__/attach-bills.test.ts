import { describe, expect, it } from "vitest";
import { splitAttachable, type AttachBill } from "../procurement/attach-bills";

const account = { id: "a1", vendor_id: "v1" };
const bill = (id: string, patch: Partial<AttachBill> = {}): AttachBill => ({
  id, vendor_id: "v1", billing_account_id: null, approval_status: "approved", ...patch,
});

describe("splitAttachable", () => {
  it("attaches untagged bills of the same vendor", () => {
    expect(splitAttachable([bill("1"), bill("2", { approval_status: "pending" })], account).ok).toEqual(["1", "2"]);
  });
  it("skips another vendor's bill", () => {
    const r = splitAttachable([bill("1", { vendor_id: "v2" })], account);
    expect(r.ok).toEqual([]);
    expect(r.skipped[0].reason).toBe("different vendor");
  });
  it("skips dead bills", () => {
    expect(splitAttachable([bill("1", { approval_status: "rejected" }), bill("2", { approval_status: "withdrawn" })], account).ok).toEqual([]);
  });
  it("never moves a bill off another account", () => {
    const r = splitAttachable([bill("1", { billing_account_id: "a2" }), bill("2", { billing_account_id: "a1" })], account);
    expect(r.ok).toEqual([]);
    expect(r.skipped.map((s) => s.reason)).toEqual(["already on another account", "already on this account"]);
  });
});
