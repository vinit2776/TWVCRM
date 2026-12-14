import jsPDF from "jspdf";

/**
 * Printing a Leave & License on stamp paper: only page 1 goes on the stamp
 * paper, with nothing above the start line (the printed stamp sits there), no
 * branding and no colour. Later pages go on plain A4.
 */
export const STAMP_PAPER_SIZES = ["a4", "legal"] as const;
export type StampPaperSize = (typeof STAMP_PAPER_SIZES)[number];

export const STAMP_PAPER_SIZE_LABELS: Record<StampPaperSize, string> = { a4: "A4", legal: "Legal" };

/** Millimetres from the top of page 1. Stamp areas vary, so this is adjustable. */
export const DEFAULT_STAMP_START_MM = 130;
export const MIN_STAMP_START_MM = 40;
export const MAX_STAMP_START_MM = 220;

export interface StampLayout {
  paper: StampPaperSize;
  startMm: number;
}

/** The stamp-paper layout an agreement's variables ask for, or null for a normal print. */
export function stampLayoutOf(variables: unknown): StampLayout | null {
  const v = (variables ?? {}) as { print_format?: string; stamp_paper_size?: string; stamp_start_mm?: number };
  if (v.print_format !== "stamp") return null;
  const start = Number(v.stamp_start_mm);
  return {
    paper: v.stamp_paper_size === "legal" ? "legal" : "a4",
    startMm: Number.isFinite(start) && start >= MIN_STAMP_START_MM && start <= MAX_STAMP_START_MM ? start : DEFAULT_STAMP_START_MM,
  };
}

/**
 * One page to print on plain paper and hold against the stamp paper: it marks
 * where printing starts, and a 100 mm ruler shows if the printer is scaling.
 */
export function generateStampTestSheet({ paper, startMm }: StampLayout): jsPDF {
  const doc = new jsPDF({ format: paper });
  const width = doc.internal.pageSize.getWidth();

  doc.setLineWidth(0.4);
  doc.line(15, startMm, width - 15, startMm);
  doc.setFontSize(10);
  doc.text(`Printing starts here: ${startMm} mm from the top (${STAMP_PAPER_SIZE_LABELS[paper]} paper)`, 15, startMm + 6);
  doc.text("Hold this sheet over the stamp paper. The line must be below the printed stamp.", 15, startMm + 12);

  const rulerY = startMm + 28;
  doc.line(15, rulerY, 115, rulerY);
  for (let mm = 0; mm <= 100; mm += 10) {
    doc.line(15 + mm, rulerY - 2, 15 + mm, rulerY + 2);
    doc.text(String(mm), 15 + mm, rulerY + 7, { align: "center" });
  }
  doc.text("This ruler must measure exactly 100 mm. If not, print at actual size (100%).", 15, rulerY + 14);
  return doc;
}
