import { describe, it, expect } from "vitest";
import { maskPhone } from "@/lib/utils";

describe("maskPhone", () => {
  it("keeps only the last four digits", () => {
    expect(maskPhone("919876543210")).toBe("XXXXXXXX3210");
  });

  it("ignores spaces, plus signs and dashes in the input", () => {
    expect(maskPhone("+91 98765-43210")).toBe("XXXXXXXX3210");
  });

  it("never returns the full number", () => {
    expect(maskPhone("9876543210")).not.toContain("98765");
  });

  it("returns unknown for empty or too-short input", () => {
    expect(maskPhone(null)).toBe("unknown");
    expect(maskPhone(undefined)).toBe("unknown");
    expect(maskPhone("")).toBe("unknown");
    expect(maskPhone("123")).toBe("unknown");
  });
});
