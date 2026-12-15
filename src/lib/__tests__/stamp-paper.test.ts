import { describe, it, expect } from "vitest";
import type jsPDF from "jspdf";
import { generateLeaveLicensePdf, mergeLeaveLicenseVariables, type LeaveLicenseVariables } from "@/lib/leave-license-generator";
import { stampLayoutOf, generateStampTestSheet } from "@/lib/stamp-paper";

const base = mergeLeaveLicenseVariables({
  agreementNumber: "T-1", agreementDate: "2027-01-05", clientName: "Asha", clientEntityType: "pvt_ltd",
  clientAddress: "1 Test Road, Chennai 600001", locationName: "Centre", locationAddress: "12 Mount Road, Chennai 600002",
  purpose: "business_address", rate: 12000, tenureMonths: 12, startDate: "2027-01-01", securityDeposit: 0,
} as Parameters<typeof mergeLeaveLicenseVariables>[0]);

type Extra = { print_format?: string; stamp_paper_size?: string; stamp_start_mm?: number };
const draw = (extra: Extra, options?: Parameters<typeof generateLeaveLicensePdf>[1]) =>
  generateLeaveLicensePdf({ ...base, ...extra } as LeaveLicenseVariables, options);

/** Content-stream operators of one page. */
const ops = (doc: jsPDF, page: number) =>
  (doc.internal as unknown as { pages: string[][] }).pages[page].join("\n");
const height = (doc: jsPDF, page: number) => {
  doc.setPage(page);
  return doc.internal.pageSize.getHeight();
};
/** Baselines of every piece of text on a page, in mm from the top. */
const baselines = (doc: jsPDF, page: number) => {
  const h = height(doc, page);
  return [...ops(doc, page).matchAll(/(-?[\d.]+) (-?[\d.]+) Td/g)].map((m) => h - (Number(m[2]) * 25.4) / 72);
};
// jsPDF writes a grey as "g"/"G" and anything with colour as "rg"/"RG".
const colourOps = (doc: jsPDF, page: number) => ops(doc, page).match(/ (rg|RG)\b/g) ?? [];
const greyOps = (doc: jsPDF, page: number) => ops(doc, page).match(/ (g|G)\b/g) ?? [];
const pages = (doc: jsPDF) => Array.from({ length: doc.getNumberOfPages() }, (_, i) => i + 1);

describe("stamp paper", () => {
  it.each([[130], [90], [180]])("puts nothing above a %i mm start on page 1", (start) => {
    const doc = draw({ print_format: "stamp", stamp_start_mm: start });
    // Guard against passing because nothing was found.
    expect(baselines(doc, 1).length).toBeGreaterThan(3);
    expect(Math.min(...baselines(doc, 1))).toBeGreaterThanOrEqual(start + 5);
    expect(ops(doc, 1)).not.toMatch(/ Do\b/);
    expect(ops(doc, 1)).not.toMatch(/ re\b/);
  });

  it("uses the stamp paper size for page 1 only, and A4 after it", () => {
    const doc = draw({ print_format: "stamp", stamp_paper_size: "legal" }, { applyCompanyStamp: false });
    expect(Math.round(height(doc, 1))).toBe(356);
    for (const p of pages(doc).slice(1)) expect(Math.round(height(doc, p))).toBe(297);
  });

  it("has no colour, header or footer on any page", () => {
    const doc = draw({ print_format: "stamp" });
    for (const p of pages(doc)) {
      expect(greyOps(doc, p).length).toBeGreaterThan(0);
      expect(colourOps(doc, p)).toEqual([]);
      expect(ops(doc, p)).not.toContain("www.theworkvilla.com");
    }
  });
});

describe("normal printing", () => {
  it.each([[undefined], ["a4"], ["estamp"]])("stays branded A4 for %s", (format) => {
    const doc = draw({ print_format: format });
    expect(Math.round(height(doc, 1))).toBe(297);
    expect(ops(doc, 1)).toContain("www.theworkvilla.com");
    expect(colourOps(doc, 1).length).toBeGreaterThan(0);
  });
});

describe("layout choice", () => {
  it("defaults to A4 starting at 130 mm, and ignores a start out of range", () => {
    expect(stampLayoutOf({ print_format: "stamp" })).toEqual({ paper: "a4", startMm: 130 });
    expect(stampLayoutOf({ print_format: "stamp", stamp_start_mm: 5 })?.startMm).toBe(130);
    expect(stampLayoutOf({ print_format: "a4" })).toBeNull();
  });
  it("draws a test sheet marking the start line", () => {
    const doc = generateStampTestSheet({ paper: "legal", startMm: 140 });
    expect(doc.output()).toContain("Printing starts here: 140 mm");
  });
});
