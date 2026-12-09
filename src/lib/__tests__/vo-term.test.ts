import { describe, it, expect } from "vitest";
import { termEndDate, termLabel, termKeyFor, VO_TERMS } from "@/lib/vo-term";

describe("termEndDate", () => {
  it("11 months from 1 Jan 2027 ends 30 Nov 2027", () => {
    expect(termEndDate("2027-01-01", 11, 0)).toBe("2027-11-30");
  });
  it("11 months 29 days from 1 Jan 2027 ends 29 Dec 2027", () => {
    expect(termEndDate("2027-01-01", 11, 29)).toBe("2027-12-29");
  });
  it("caps 11m29d so a short February cannot run past 12 months", () => {
    expect(termEndDate("2026-03-01", 11, 29)).toBe("2027-02-27");
  });
  it("12, 22, 24 and 36 months", () => {
    expect(termEndDate("2027-01-01", 12)).toBe("2027-12-31");
    expect(termEndDate("2027-01-01", 22)).toBe("2028-10-31");
    expect(termEndDate("2027-01-01", 24)).toBe("2028-12-31");
    expect(termEndDate("2027-01-01", 36)).toBe("2029-12-31");
  });
  it("clamps a start on the 29th, 30th or 31st into a short month", () => {
    expect(termEndDate("2026-03-31", 11, 0)).toBe("2027-02-27");
    expect(termEndDate("2026-01-31", 1, 0)).toBe("2026-02-27");
    expect(termEndDate("2026-03-30", 11, 0)).toBe("2027-02-27");
  });
  it("never ends before it starts", () => {
    for (const t of VO_TERMS) {
      for (const s of ["2026-01-29", "2026-02-28", "2026-03-01", "2027-12-31"]) {
        const e = termEndDate(s, t.months, t.extraDays)!;
        expect(e > s).toBe(true);
      }
    }
  });
  it("is null with no start, no term or a bad date", () => {
    expect(termEndDate(null, 11)).toBeNull();
    expect(termEndDate("2027-01-01", 0)).toBeNull();
    expect(termEndDate("2027-01-01", null)).toBeNull();
    expect(termEndDate("not-a-date", 11)).toBeNull();
  });
  it("accepts an ISO timestamp for the start", () => {
    expect(termEndDate("2027-01-01T00:00:00.000Z", 12)).toBe("2027-12-31");
  });
});

describe("termLabel and termKeyFor", () => {
  it("labels months and days", () => {
    expect(termLabel(11, 29)).toBe("11 months 29 days");
    expect(termLabel(12, 0)).toBe("12 months");
    expect(termLabel(1, 1)).toBe("1 month 1 day");
    expect(termLabel(null, 0)).toBe("");
  });
  it("maps a stored term to its select key", () => {
    expect(termKeyFor(11, 29)).toBe("11m29d");
    expect(termKeyFor(24, 0)).toBe("24m");
    expect(termKeyFor(12, 0)).toBe("other");
    expect(termKeyFor(null, 0)).toBe("");
  });
});
