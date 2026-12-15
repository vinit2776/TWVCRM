import { describe, expect, it } from "vitest";
import { reportEditState } from "@/lib/procurement/service-report-edit";

describe("reportEditState", () => {
  it("is open with no invoice, or a dead one", () => {
    expect(reportEditState(null)).toBe("open");
    expect(reportEditState({ approval_status: "rejected" })).toBe("open");
    expect(reportEditState({ approval_status: "withdrawn" })).toBe("open");
  });
  it("warns while the invoice waits for approval", () => {
    expect(reportEditState({ approval_status: "pending" })).toBe("invoice_pending");
  });
  it("locks once approved", () => {
    expect(reportEditState({ approval_status: "approved" })).toBe("locked");
  });
});
