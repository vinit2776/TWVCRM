import { describe, it, expect } from "vitest";
import { leadPhoneMatchFilter, duplicatePhoneMessage } from "@/lib/lead-duplicate";

describe("leadPhoneMatchFilter", () => {
  it("matches the canonical 10 digits however the number was typed", () => {
    for (const typed of ["9876543210", "+91 98765 43210", "098765-43210", "91 9876543210"]) {
      const f = leadPhoneMatchFilter([typed])!;
      expect(f).toContain("mobile.eq.9876543210");
      expect(f).toContain("phone.eq.9876543210");
      // Also catches older leads saved with separators.
      expect(f).toContain("mobile.match.9[^0-9]*8");
    }
  });

  it("checks both numbers given, without repeating clauses", () => {
    const f = leadPhoneMatchFilter(["9876543210", "+91 9876543210", "04412345678"])!;
    expect(f.split(",").filter((c) => c === "mobile.eq.9876543210")).toHaveLength(1);
    expect(f).toContain("mobile.eq.4412345678");
  });

  it("skips blank and too-short numbers", () => {
    expect(leadPhoneMatchFilter([undefined, null, "", "12345"])).toBeNull();
    expect(leadPhoneMatchFilter(["", "9876543210"])).not.toBeNull();
  });
});

describe("duplicatePhoneMessage", () => {
  it("names the existing lead", () => {
    expect(duplicatePhoneMessage({ first_name: "Asha", last_name: null })).toContain("Asha.");
    expect(duplicatePhoneMessage({ first_name: "Asha", last_name: "Rao" })).toContain("Asha Rao");
  });
});
