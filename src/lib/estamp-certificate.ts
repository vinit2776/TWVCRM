import { PDFDocument } from "pdf-lib";

/**
 * An e-stamp bought outside the CRM is a certificate (PDF or scan) that travels
 * in front of the agreement it was bought for.
 */
export const ESTAMP_MAX_BYTES = 10 * 1024 * 1024;

export const ESTAMP_MISSING =
  "Upload the e-stamp certificate and enter its number before signing.";

export function estampUploadFolder(caseId: string): string {
  return `case-agreements/${caseId}/estamp-uploads`;
}

export type CertificateKind = "pdf" | "png" | "jpg";

/** Judged by content, not by what the file is called. */
export function certificateKind(bytes: Uint8Array): CertificateKind | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return "pdf";
  if (starts(0x89, 0x50, 0x4e, 0x47)) return "png";
  if (starts(0xff, 0xd8, 0xff)) return "jpg";
  return null;
}

export function hasEstampCertificate(variables: unknown): boolean {
  const v = (variables ?? {}) as { estamp_certificate_document_id?: string; estamp_certificate_number?: string };
  return !!v.estamp_certificate_document_id && !!v.estamp_certificate_number;
}

const A4: [number, number] = [595.28, 841.89];

/** The certificate's page(s) followed by the agreement. Throws if the certificate can't be read. */
export async function prependCertificate(agreement: Uint8Array, certificate: Uint8Array): Promise<Uint8Array> {
  const kind = certificateKind(certificate);
  if (!kind) throw new Error("The e-stamp certificate is not a PDF, PNG or JPG file.");

  const out = await PDFDocument.create();
  if (kind === "pdf") {
    const source = await PDFDocument.load(certificate);
    if (source.getPageCount() === 0) throw new Error("The e-stamp certificate has no readable page.");
    for (const page of await out.copyPages(source, source.getPageIndices())) out.addPage(page);
  } else {
    const image = kind === "png" ? await out.embedPng(certificate) : await out.embedJpg(certificate);
    const page = out.addPage(A4);
    const scale = Math.min((A4[0] - 40) / image.width, (A4[1] - 40) / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    page.drawImage(image, { x: (A4[0] - width) / 2, y: (A4[1] - height) / 2, width, height });
  }

  const body = await PDFDocument.load(agreement);
  for (const page of await out.copyPages(body, body.getPageIndices())) out.addPage(page);
  return out.save();
}
