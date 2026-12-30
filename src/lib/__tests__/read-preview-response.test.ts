import { describe, expect, it } from "vitest";
import { readPreviewResponse } from "@/lib/send-preview";

describe("readPreviewResponse", () => {
  it("passes a preview through", () => {
    const preview = { email: { to: "a@example.com", cc: [], subject: "s", html: "h", attachments: [] } };
    expect(readPreviewResponse(200, { preview })).toEqual({ preview, error: null });
  });

  it("blocks the send when the route refuses, with its reason", () => {
    const error = "GST invoice can only be generated after full payment is received.";
    expect(readPreviewResponse(400, { error })).toEqual({ preview: { blocked: error }, error: null });
    expect(readPreviewResponse(403, { error: "Forbidden" }).preview?.blocked).toBe("Forbidden");
  });

  it("does not block when only the preview failed", () => {
    expect(readPreviewResponse(500, { error: "boom" })).toEqual({ preview: null, error: "boom" });
    expect(readPreviewResponse(504, null)).toEqual({ preview: null, error: "HTTP 504" });
    expect(readPreviewResponse(200, { preview: null, previewUnavailable: "Not yet" })).toEqual({ preview: null, error: "Not yet" });
  });
});
