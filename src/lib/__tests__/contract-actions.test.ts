import { describe, expect, it } from "vitest";
import { CONTRACT_ACTIONS, canStartESigning } from "@/lib/click-confidence/contract-actions";

describe("contract click actions", () => {
  it("only admin, manager and sales rep can start e-signing", () => {
    expect(canStartESigning("admin")).toBe(true);
    expect(canStartESigning("manager")).toBe(true);
    expect(canStartESigning("sales_rep")).toBe(true);
    for (const r of ["accounts", "floor_manager", "fms", "office_admin", null, undefined]) {
      expect(canStartESigning(r)).toBe(false);
    }
  });

  it("money and no-undo clicks are red", () => {
    expect(CONTRACT_ACTIONS.activate.size).toBe("final");
    expect(CONTRACT_ACTIONS.activateOverride.size).toBe("final");
    expect(CONTRACT_ACTIONS.withdraw.size).toBe("final");
  });

  it("status-only clicks that can't be undone are amber and tell nobody (decision 1)", () => {
    for (const k of ["accept", "reject", "extend", "decline"] as const) {
      expect(CONTRACT_ACTIONS[k].size).toBe("tells");
      expect(CONTRACT_ACTIONS[k].whoIsTold).toBe("Nobody.");
    }
  });

  it("keys are unique and no answer is empty", () => {
    const all = Object.values(CONTRACT_ACTIONS);
    expect(new Set(all.map((a) => a.key)).size).toBe(all.length);
    for (const a of all) {
      for (const f of [a.button, a.does, a.whoIsTold, a.undo, a.next, a.finishes]) {
        expect(f.trim().length).toBeGreaterThan(0);
      }
    }
  });
});

describe("size label", () => {
  it("amber clicks that tell nobody don't claim someone is told", async () => {
    const { clickSizeLabel } = await import("@/lib/click-confidence/actions");
    expect(clickSizeLabel(CONTRACT_ACTIONS.extend)).toBe("Can't be undone, tells nobody");
    expect(clickSizeLabel(CONTRACT_ACTIONS.sendAgreement)).toBe("Someone outside is told");
    expect(clickSizeLabel(CONTRACT_ACTIONS.activate)).toBe("Money or can't be undone");
  });
});
