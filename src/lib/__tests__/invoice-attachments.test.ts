import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import type { SupabaseClient } from "@supabase/supabase-js";
import { invoiceAttachments, mergeSupportingDocuments } from "@/lib/reimbursement-supporting-docs";

const pdf = async (pages: number) => { const d = await PDFDocument.create(); for (let i = 0; i < pages; i++) d.addPage(); return Buffer.from(await d.save()) as Buffer<ArrayBuffer>; };
const doc = (name: string, mime = "application/pdf") => ({ file_path: name, file_name: name, file_mime_type: mime });
const storage = (files: Record<string, Uint8Array>) => ({
  storage: { from: () => ({ download: async (p: string) => files[p] ? { data: new Blob([new Uint8Array(files[p])]), error: null } : { data: null, error: { message: "gone" } } }) },
}) as unknown as SupabaseClient;
const pages = async (b: Buffer) => (await PDFDocument.load(b)).getPageCount();

describe("mergeSupportingDocuments", () => {
  it("adds every page of every file after the invoice", async () => {
    const db = storage({ a: await pdf(2), b: await pdf(1) });
    expect(await pages(await mergeSupportingDocuments(db, await pdf(1), [doc("a"), doc("b")], { strict: true }))).toBe(4);
  });
  it("stops a case invoice when a file can't be added, naming it", async () => {
    const db = storage({ bad: new TextEncoder().encode("%PDF-1.7 broken") });
    await expect(mergeSupportingDocuments(db, await pdf(1), [doc("bad")], { strict: true })).rejects.toThrow('"bad"');
    await expect(mergeSupportingDocuments(db, await pdf(1), [doc("missing")], { strict: true })).rejects.toThrow('"missing"');
  });
  it("still skips a bad receipt on a reimbursement", async () => {
    expect(await pages(await mergeSupportingDocuments(storage({}), await pdf(1), [doc("missing")]))).toBe(1);
  });
});

describe("invoiceAttachments", () => {
  it("takes nothing for other invoice types", async () => {
    expect(await invoiceAttachments({} as SupabaseClient, { id: "s", statement_type: "rent" })).toEqual({ docs: [], strict: false });
  });
});

// A send path that skips the merge would send a case invoice without its documents.
describe("every place that makes the invoice file", () => {
  it.each([
    "src/lib/send-proforma.ts",
    "src/lib/proforma-pdf.ts",
    "src/app/api/billing-statements/[id]/generate-gst-invoice/route.ts",
    "src/app/api/billing-statements/[id]/upload-gst-invoice/route.ts",
  ])("%s asks for the attachments and passes strictness on", (file) => {
    const src = readFileSync(join(process.cwd(), file), "utf8");
    expect(src).toContain("invoiceAttachments(");
    expect(src).not.toContain("fetchSupportingDocuments(");
    expect(src).toMatch(/mergeSupportingDocuments\([^;]*\{ strict/);
  });
});
