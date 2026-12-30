import { describe, it, expect } from "vitest";
import { canRemoveAttachment, safeFileName } from "../petty-cash-attachments";

const entry = (status: string) => ({ submitted_by: "u1", status });

describe("canRemoveAttachment", () => {
  it("uploader can remove only while the record is open", () => {
    expect(canRemoveAttachment("manager", "u1", { uploaded_by: "u1" }, false)).toBe(true);
    expect(canRemoveAttachment("manager", "u1", { uploaded_by: "u1" }, true)).toBe(false);
    expect(canRemoveAttachment("manager", "u2", { uploaded_by: "u1" }, false)).toBe(false);
  });
  it("accounts/admin can always remove", () => {
    expect(canRemoveAttachment("accounts", "u9", { uploaded_by: "u1" }, true)).toBe(true);
  });
});

describe("safeFileName", () => {
  it("strips path tricks and keeps a readable name", () => {
    expect(safeFileName("../../Bill #1 (final).jpg")).toBe("....Bill-1-final.jpg");
    expect(safeFileName("///")).toBe("file");
  });
});
