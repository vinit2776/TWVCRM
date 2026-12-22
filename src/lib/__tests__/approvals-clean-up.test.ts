import { describe, expect, it } from "vitest";
import type { WaitingItem } from "@/lib/waiting-for-me-types";
import { cleanUpBody, isBulkRejectable, kindSummary, splitForCleanUp } from "@/lib/approvals-clean-up";

function item(id: string, label: string, reject?: { label: string; reasonKeys: string[]; minLength: number }): WaitingItem {
  return {
    id,
    kind: label.toLowerCase(),
    label,
    title: id,
    subtitle: "",
    link: `/x/${id}`,
    created_at: "2026-01-01T00:00:00Z",
    inline: false,
    decision: {
      approve: { method: "PATCH", url: `/api/x/${id}` },
      ...(reject ? { reject: { request: { method: "PATCH", url: `/api/x/${id}` }, ...reject } } : {}),
    },
  };
}

describe("approvals clean-up", () => {
  const mr = item("mr1", "Material request", { label: "Reject", reasonKeys: ["rejection_reason"], minLength: 1 });
  const adv = item("adv1", "PO advance", { label: "Reject", reasonKeys: [], minLength: 0 });
  const addendum = item("add1", "Addendum", { label: "Send back", reasonKeys: ["note"], minLength: 5 });
  const transfer = item("st1", "Stock transfer");
  const noDecision: WaitingItem = { ...item("x1", "Other"), decision: undefined };

  it("only a plain Reject can be done in bulk", () => {
    expect(isBulkRejectable(mr)).toBe(true);
    expect(isBulkRejectable(adv)).toBe(true);
    expect(isBulkRejectable(addendum)).toBe(false);
    expect(isBulkRejectable(transfer)).toBe(false);
    expect(isBulkRejectable(noDecision)).toBe(false);
  });

  it("lists everything else to open individually, never drops it", () => {
    const { closable, manual } = splitForCleanUp([mr, transfer, adv, addendum, noDecision]);
    expect(closable.map((i) => i.id)).toEqual(["mr1", "adv1"]);
    expect(manual.map((i) => i.id)).toEqual(["st1", "add1", "x1"]);
  });

  it("writes the reason into every reason key, and nothing when there are none", () => {
    expect(cleanUpBody(["note", "required_changes"], "old, done offline")).toEqual({ note: "old, done offline", required_changes: "old, done offline" });
    expect(cleanUpBody([], "old, done offline")).toEqual({});
  });

  it("summarises kinds, most common first", () => {
    const mr2 = { ...mr, id: "mr2" };
    expect(kindSummary([adv, mr, mr2])).toBe("2 × Material request, 1 × PO advance");
  });
});
