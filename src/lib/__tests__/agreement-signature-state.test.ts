import { describe, it, expect } from "vitest";
import {
  signatureState,
  isLegacyStampOnlyExecuted,
  canCancelCompanyStamp,
  isHalfSigned,
  isAwaitingCompanyStamp,
} from "@/lib/agreement-signature-state";

describe("signatureState", () => {
  it("is not signed with nothing on file", () => {
    expect(signatureState({ status: "sent_to_client" })).toBe("not_signed");
  });
  it("is signed by us only after stamping", () => {
    expect(signatureState({ status: "internally_approved", stamp_reference: "S-1", company_stamped_at: "2026-12-05" })).toBe("signed_by_us_only");
  });
  it("treats an older stamped row with no stamped_at as stamped", () => {
    expect(signatureState({ status: "executed", stamp_reference: "S-1" })).toBe("signed_by_us_only");
  });
  it("is signed by the customer only when their copy came first", () => {
    expect(signatureState({ status: "executed", customer_signed_at: "2026-12-05" })).toBe("signed_by_customer_only");
  });
  it("is signed by both with the stamp and the customer copy", () => {
    expect(signatureState({ stamp_reference: "S-1", customer_signed_at: "2026-12-05" })).toBe("signed_by_both");
  });
  it("counts a completed e-sign as the customer's signature", () => {
    expect(signatureState({ stamp_reference: "S-1", leegality_status: "COMPLETED" })).toBe("signed_by_both");
  });
});

describe("isLegacyStampOnlyExecuted", () => {
  it("flags an executed agreement that only carries our stamp", () => {
    expect(isLegacyStampOnlyExecuted({ status: "executed", stamp_reference: "S-1" })).toBe(true);
  });
  it("does not flag a new-style stamped agreement that is not executed", () => {
    expect(isLegacyStampOnlyExecuted({ status: "sent_to_client", stamp_reference: "S-1" })).toBe(false);
  });
  it("does not flag one the customer has signed", () => {
    expect(isLegacyStampOnlyExecuted({ status: "executed", stamp_reference: "S-1", customer_signed_at: "x" })).toBe(false);
  });
});

describe("canCancelCompanyStamp", () => {
  it("allows cancelling before the customer copy exists", () => {
    expect(canCancelCompanyStamp({ stamp_reference: "S-1" })).toBe(true);
  });
  it("refuses once the customer copy is on file", () => {
    expect(canCancelCompanyStamp({ stamp_reference: "S-1", customer_signed_at: "x" })).toBe(false);
  });
  it("refuses when nothing was stamped", () => {
    expect(canCancelCompanyStamp({ status: "draft" })).toBe(false);
  });
});

describe("half-signed agreements", () => {
  it("is half signed with either side on file until executed", () => {
    expect(isHalfSigned({ status: "draft", company_stamped_at: "2026-12-01" })).toBe(true);
    expect(isHalfSigned({ status: "sent_to_client", customer_signed_at: "2026-12-01" })).toBe(true);
    expect(isHalfSigned({ status: "executed", stamp_reference: "S-1" })).toBe(false);
    expect(isHalfSigned({ status: "draft" })).toBe(false);
  });
  it("waits for our stamp only when the customer signed first", () => {
    expect(isAwaitingCompanyStamp({ status: "sent_to_client", customer_signed_at: "2026-12-01" })).toBe(true);
    expect(isAwaitingCompanyStamp({ status: "sent_to_client", customer_signed_at: "x", company_stamped_at: "y" })).toBe(false);
    expect(isAwaitingCompanyStamp({ status: "executed", customer_signed_at: "x" })).toBe(false);
  });
});
