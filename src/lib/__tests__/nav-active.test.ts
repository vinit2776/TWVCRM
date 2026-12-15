import { describe, it, expect } from "vitest";
import { activeHref } from "../nav-active";

const hrefs = ["/procurement", "/procurement/amc", "/procurement/orders", "/facility"];

describe("activeHref", () => {
  it("picks the most specific entry", () => {
    expect(activeHref("/procurement/amc", hrefs)).toBe("/procurement/amc");
    expect(activeHref("/procurement/orders/123", hrefs)).toBe("/procurement/orders");
    expect(activeHref("/procurement", hrefs)).toBe("/procurement");
    expect(activeHref("/payroll", hrefs)).toBeNull();
  });
});
