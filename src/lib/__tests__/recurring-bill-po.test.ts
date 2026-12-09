import { describe, expect, it } from "vitest";
import { poSkipsDelivery } from "../procurement/recurring-bill-po";

describe("poSkipsDelivery", () => {
  it("skips delivery for a goods PO whose request names an account", () => {
    expect(poSkipsDelivery({ poType: "goods", requestBillingAccountId: "acc-1" })).toBe(true);
  });
  it("keeps delivery for an ordinary goods PO", () => {
    expect(poSkipsDelivery({ poType: "goods", requestBillingAccountId: null })).toBe(false);
    expect(poSkipsDelivery({ poType: "goods", requestBillingAccountId: undefined })).toBe(false);
  });
  it("leaves service POs on their own cycle rules", () => {
    expect(poSkipsDelivery({ poType: "service", requestBillingAccountId: "acc-1" })).toBe(false);
  });
});
