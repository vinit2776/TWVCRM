import { describe, expect, it } from "vitest";
import { BILLING_ACTIONS, canFinalizeStatement } from "@/lib/click-confidence/billing-actions";
import { needsCheck } from "@/lib/click-confidence/actions";

describe("billing actions", () => {
  it("only the roles that send bills may finalize", () => {
    for (const r of ["admin", "manager", "accounts", "sales_rep"]) expect(canFinalizeStatement(r)).toBe(true);
    for (const r of ["fms", "floor_manager", "office_admin", "coordinator", "it_manager", null, undefined]) expect(canFinalizeStatement(r)).toBe(false);
  });

  it("finalize and the first send ask first; revert to draft doesn't", () => {
    expect(needsCheck(BILLING_ACTIONS.finalize.size)).toBe(true);
    expect(needsCheck(BILLING_ACTIONS.sendProforma.size)).toBe(true);
    expect(needsCheck(BILLING_ACTIONS.revertToDraft.size)).toBe(false);
    expect(BILLING_ACTIONS.voidReissue.size).toBe("final");
  });

  it("every entry answers all four questions", () => {
    for (const a of Object.values(BILLING_ACTIONS)) {
      for (const f of [a.does, a.whoIsTold, a.undo, a.next, a.finishes]) expect(f.length).toBeGreaterThan(5);
    }
  });
});
