import { PDFDocument } from "pdf-lib";

/**
 * Reference documents that travel with an aggregator case's invoice. They belong
 * to the case, so a voided and re-raised invoice still has them, and they are
 * fixed once the invoice has gone out.
 */
export const REFERENCE_LIMITS = { files: 10, totalBytes: 10 * 1024 * 1024 };

export type ReferenceKind = { mime: "application/pdf" | "image/png" | "image/jpeg"; ext: "pdf" | "png" | "jpg" };

export function referenceKind(bytes: Uint8Array): ReferenceKind | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return { mime: "application/pdf", ext: "pdf" };
  if (starts(0x89, 0x50, 0x4e, 0x47)) return { mime: "image/png", ext: "png" };
  if (starts(0xff, 0xd8, 0xff)) return { mime: "image/jpeg", ext: "jpg" };
  return null;
}

export function referenceUploadFolder(caseId: string): string {
  return `case-invoice-references/${caseId}`;
}

/** Why a file can't be attached, or null. A damaged or locked PDF is refused now, not at sending. */
export async function referenceProblem(
  bytes: Uint8Array,
  existing: { count: number; bytes: number },
): Promise<string | null> {
  if (existing.count >= REFERENCE_LIMITS.files) return `At most ${REFERENCE_LIMITS.files} reference documents.`;
  if (existing.bytes + bytes.length > REFERENCE_LIMITS.totalBytes) {
    return "Reference documents must be under 10 MB in total.";
  }
  const kind = referenceKind(bytes);
  if (!kind) return "Only PDF, PNG and JPG files can be attached.";
  if (kind.mime === "application/pdf") {
    try {
      // A broken file can "load" and only fail, or turn out empty, when its pages are read.
      if ((await PDFDocument.load(bytes)).getPageCount() === 0) throw new Error("no pages");
    } catch {
      return "That PDF is damaged or password-protected. Attach an unlocked copy.";
    }
  }
  return null;
}

/** True once any live invoice for the case has reached the customer. */
export function referencesLocked(
  statements: { proforma_sent_at: string | null; gst_invoice_sent_at: string | null; voided_at: string | null }[],
): boolean {
  return statements.some((s) => !s.voided_at && !!(s.proforma_sent_at || s.gst_invoice_sent_at));
}
