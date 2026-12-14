import { describe, expect, it } from "vitest";
import { canAcceptProrataShortfall, prorataShortfallState, prorataShortfallWarning } from "../prorata-shortfall";

describe("prorataShortfallState", () => {
  it("treats a ₹100 shortfall on a mid-size invoice as small", () => {
    const s = prorataShortfallState(23600, 23500);
    expect(s).toMatchObject({ balance: 100, tier: "small", smallLimit: 236 });
  });

  it("caps the small band at ₹500 on a large invoice", () => {
    expect(prorataShortfallState(200000, 199500).tier).toBe("small");
    expect(prorataShortfallState(200000, 199499).tier).toBe("wide");
  });

  it("uses 1% on a small invoice, so ₹500 is not small on ₹10,000", () => {
    expect(prorataShortfallState(10000, 9900).tier).toBe("small");
    expect(prorataShortfallState(10000, 9899).tier).toBe("wide");
  });

  it("accepts exactly 90% received as wide and anything below as blocked", () => {
    expect(prorataShortfallState(10000, 9000).tier).toBe("wide");
    expect(prorataShortfallState(10000, 8999.99).tier).toBe("blocked");
  });

  it("is complete when fully paid, and blocked when nothing is received", () => {
    expect(prorataShortfallState(10000, 10000).tier).toBe("complete");
    expect(prorataShortfallState(10000, 0).tier).toBe("blocked");
  });

  it("settles against the whole-rupee total like the statement does", () => {
    expect(prorataShortfallState(23599.6, 23600).tier).toBe("complete");
  });
});

describe("canAcceptProrataShortfall", () => {
  it("lets any role accept a small shortfall", () => {
    expect(canAcceptProrataShortfall("small", "sales_rep")).toBe(true);
  });
  it("limits a wide shortfall to admin and manager", () => {
    expect(canAcceptProrataShortfall("wide", "sales_rep")).toBe(false);
    expect(canAcceptProrataShortfall("wide", "accounts")).toBe(false);
    expect(canAcceptProrataShortfall("wide", "manager")).toBe(true);
    expect(canAcceptProrataShortfall("wide", "admin")).toBe(true);
  });
  it("never accepts a blocked one", () => {
    expect(canAcceptProrataShortfall("blocked", "admin")).toBe(false);
  });
});

describe("prorataShortfallWarning", () => {
  it("names what is received and what stays open", () => {
    const text = prorataShortfallWarning(prorataShortfallState(23600, 23500));
    expect(text).toContain("₹23,500 of ₹23,600");
    expect(text).toContain("₹100");
    expect(text).toContain("Receivables");
  });
});
