import { describe, it, expect } from "vitest";
import { PDFDocument } from "pdf-lib";
import type { SupabaseClient } from "@supabase/supabase-js";
import { certificateKind, hasEstampCertificate, prependCertificate } from "@/lib/estamp-certificate";
import { renderLeaveLicensePdf } from "@/lib/leave-license-render";
import { mergeLeaveLicenseVariables } from "@/lib/leave-license-generator";

// A 1x1 white PNG.
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==", "base64"));

async function pdfOf(...widths: number[]) {
  const doc = await PDFDocument.create();
  widths.forEach((w) => doc.addPage([w, 800]));
  return doc.save();
}
const widths = async (bytes: Uint8Array) => (await PDFDocument.load(bytes)).getPages().map((p) => Math.round(p.getWidth()));

describe("e-stamp certificate", () => {
  it("is judged by content", async () => {
    expect(certificateKind(await pdfOf(100))).toBe("pdf");
    expect(certificateKind(PNG)).toBe("png");
    expect(certificateKind(new TextEncoder().encode("hello"))).toBeNull();
  });
  it("goes in front of the agreement, every page of it, in order", async () => {
    expect(await widths(await prependCertificate(await pdfOf(500, 501), await pdfOf(300, 301)))).toEqual([300, 301, 500, 501]);
  });
  it("refuses a damaged PDF rather than attach nothing", async () => {
    await expect(prependCertificate(await pdfOf(500), new TextEncoder().encode("%PDF-1.7 broken"))).rejects.toThrow();
  });
  it("puts a scanned image on its own A4 page", async () => {
    expect(await widths(await prependCertificate(await pdfOf(500), PNG))).toEqual([595, 500]);
  });
  it("needs both the file and the number", () => {
    expect(hasEstampCertificate({ estamp_certificate_document_id: "d" })).toBe(false);
    expect(hasEstampCertificate({ estamp_certificate_document_id: "d", estamp_certificate_number: "IN-1" })).toBe(true);
  });
});

describe("renderLeaveLicensePdf", () => {
  const base = mergeLeaveLicenseVariables({
    agreementNumber: "T-1", agreementDate: "2027-01-05", clientName: "Asha", clientEntityType: "llp",
    clientAddress: "1 Test Road, Chennai 600001", locationName: "Centre", locationAddress: "12 Mount Road, Chennai 600002",
    purpose: "business_address", rate: 12000, tenureMonths: 12, startDate: "2027-01-01", securityDeposit: 0,
  } as Parameters<typeof mergeLeaveLicenseVariables>[0]);

  const db = (certificate: Uint8Array | null) => ({
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { file_path: "p" }, error: null }) }) }) }),
    storage: { from: () => ({ download: async () => ({ data: certificate ? new Blob([new Uint8Array(certificate)]) : null, error: null }) }) },
  }) as unknown as SupabaseClient;

  const pageCount = async (vars: object, certificate: Uint8Array | null) =>
    (await widths(await renderLeaveLicensePdf(db(certificate), vars))).length;

  it("adds the certificate only for an e-stamp case", async () => {
    const certificate = await pdfOf(300);
    const plain = await pageCount(base, null);
    const withIt = { ...base, print_format: "estamp", estamp_certificate_document_id: "d" };
    expect(await pageCount(withIt, certificate)).toBe(plain + 1);
    expect(await pageCount({ ...withIt, print_format: "a4" }, certificate)).toBe(plain);
  });
  it("fails, rather than leave the certificate out, when it can't be read", async () => {
    await expect(renderLeaveLicensePdf(db(null), { ...base, print_format: "estamp", estamp_certificate_document_id: "d" }))
      .rejects.toThrow("Upload it again");
  });
});
