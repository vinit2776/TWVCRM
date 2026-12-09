import { describe, it, expect } from "vitest";
import { documentVersionChain, mayUploadToSlot, MAX_DOCUMENT_VERSIONS, type DocumentVersionRow } from "@/lib/case-document-versions";

const reader = (rows: DocumentVersionRow[]) => async (id: string) => rows.find((r) => r.id === id) ?? null;
const row = (id: string, parent: string | null, version = 1) => ({ id, parent_document_id: parent, version });

describe("document history", () => {
  it("lists every earlier file, newest first", async () => {
    const chain = await documentVersionChain("c", reader([row("a", null, 1), row("b", "a", 2), row("c", "b", 3)]));
    expect(chain.map((r) => r.id)).toEqual(["c", "b", "a"]);
  });

  it("stops at a missing parent or a loop", async () => {
    expect((await documentVersionChain("b", reader([row("b", "gone")]))).map((r) => r.id)).toEqual(["b"]);
    expect(await documentVersionChain("a", reader([row("a", "b"), row("b", "a")]))).toHaveLength(2);
  });

  it("is capped", async () => {
    const long = Array.from({ length: 80 }, (_, i) => row(`d${i}`, i ? `d${i - 1}` : null));
    expect(await documentVersionChain("d79", reader(long))).toHaveLength(MAX_DOCUMENT_VERSIONS);
  });
});

describe("replacing a file", () => {
  it("needs a reviewer once approved", () => {
    expect(mayUploadToSlot("approved", "accounts")).toBe(false);
    expect(mayUploadToSlot("approved", "coordinator")).toBe(true);
    expect(mayUploadToSlot("uploaded", "accounts")).toBe(true);
    expect(mayUploadToSlot("pending", undefined)).toBe(true);
  });
});
