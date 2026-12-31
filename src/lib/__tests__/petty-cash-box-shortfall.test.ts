import { describe, it, expect } from "vitest";
import { boxShortfall } from "../petty-cash-box";

describe("boxShortfall", () => {
  it("is zero when the box covers the payment or no amount is typed", () => {
    expect(boxShortfall(1089, 1089)).toBe(0);
    expect(boxShortfall(1089, 0)).toBe(0);
    expect(boxShortfall(1089, Number("abc"))).toBe(0);
  });
  it("is the part the box cannot cover, including when it is already below zero", () => {
    expect(boxShortfall(1089, 5000)).toBe(3911);
    expect(boxShortfall(-100, 50)).toBe(150);
    expect(boxShortfall(100.1, 100.3)).toBe(0.2);
  });
});
