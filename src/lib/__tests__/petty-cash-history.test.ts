import { describe, expect, it } from "vitest";
import { isMonth, monthRange, searchPattern, shiftMonth } from "@/lib/petty-cash-history";

describe("petty cash history", () => {
  it("moves across years", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2027-01", -1)).toBe("2026-12");
  });
  it("bounds a month in India time", () => {
    expect(monthRange("2026-12")).toEqual({
      start: "2026-12-01", end: "2027-01-01", startAt: "2026-12-01T00:00:00+05:30", endAt: "2027-01-01T00:00:00+05:30",
    });
    expect(isMonth("2026-13")).toBe(false);
  });
  it("reads amounts typed with commas, and takes wildcards literally", () => {
    expect(searchPattern(" 1,200 ")).toBe("%1200%");
    expect(searchPattern("50% off_x")).toBe("%50\\% off\\_x%");
    expect(searchPattern("Tea, milk")).toBe("%Tea, milk%");
  });
});
