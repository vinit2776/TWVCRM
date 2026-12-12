import { describe, it, expect } from "vitest";
import { checkReplacementApproval, voucherReplacementExpiry } from "../voucher-replacement-approval";

const base = {
  approval_type: "voucher_replacement",
  entity_id: "iss-1",
  requested_by: "u1",
  status: "approved",
  expires_at: null,
  consumed_at: null,
};
const ctx = { userId: "u1", issuanceId: "iss-1" };

describe("checkReplacementApproval", () => {
  it("accepts an approved, unused approval for the same user and voucher", () => {
    expect(checkReplacementApproval(base, ctx)).toEqual({ ok: true });
  });
  it("rejects a missing row, wrong type or a different voucher", () => {
    expect(checkReplacementApproval(null, ctx).ok).toBe(false);
    expect(checkReplacementApproval({ ...base, approval_type: "comp_request" }, ctx).ok).toBe(false);
    expect(checkReplacementApproval({ ...base, entity_id: "iss-2" }, ctx).ok).toBe(false);
  });
  it("rejects another user's approval", () => {
    expect(checkReplacementApproval({ ...base, requested_by: "u2" }, ctx).ok).toBe(false);
  });
  it("rejects pending, rejected and expired statuses", () => {
    for (const status of ["pending", "rejected", "expired"]) {
      expect(checkReplacementApproval({ ...base, status }, ctx).ok).toBe(false);
    }
  });
  it("rejects an approval that was already used", () => {
    expect(checkReplacementApproval({ ...base, consumed_at: "2026-12-12T05:30:00Z" }, ctx).ok).toBe(false);
  });
});

describe("voucherReplacementExpiry", () => {
  it("is 24 hours from now", () => {
    const now = new Date("2026-12-12T00:00:00Z");
    expect(voucherReplacementExpiry(now)).toBe("2026-12-13T00:00:00.000Z");
  });
});
