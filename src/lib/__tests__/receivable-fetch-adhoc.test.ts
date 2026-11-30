import { describe, expect, it } from "vitest";
import { ADHOC_UNCHASEABLE_STATUSES } from "../receivable-fetch";

describe("ADHOC_UNCHASEABLE_STATUSES", () => {
  it("never chases an invoice nobody has sent", () => {
    expect(ADHOC_UNCHASEABLE_STATUSES).toContain("draft");
  });
  it("still never chases a settled or cancelled one", () => {
    expect(ADHOC_UNCHASEABLE_STATUSES).toEqual(expect.arrayContaining(["paid", "cancelled"]));
  });
  it("keeps chasing sent and overdue invoices", () => {
    expect(ADHOC_UNCHASEABLE_STATUSES).not.toContain("sent");
    expect(ADHOC_UNCHASEABLE_STATUSES).not.toContain("overdue");
  });
});
