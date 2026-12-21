import { describe, expect, it } from "vitest";
import { PROPOSAL_ACTIONS, canReviseProposal } from "@/lib/click-confidence/proposal-actions";

describe("proposal actions", () => {
  it("lets only the roles the revise route accepts see Revise", () => {
    expect(canReviseProposal("admin")).toBe(true);
    expect(canReviseProposal("manager")).toBe(true);
    expect(canReviseProposal("sales_rep")).toBe(true);
    expect(canReviseProposal("accounts")).toBe(false);
    expect(canReviseProposal("floor_manager")).toBe(false);
    expect(canReviseProposal(null)).toBe(false);
  });

  it("checks every time before clicks that move money or can't be undone", () => {
    expect(PROPOSAL_ACTIONS.revise.size).toBe("final");
    expect(PROPOSAL_ACTIONS.recordBankTransfer.size).toBe("final");
    expect(PROPOSAL_ACTIONS.recordPaymentReceived.size).toBe("final");
  });

  it("makes Reject amber: it tells nobody but has no undo button", () => {
    expect(PROPOSAL_ACTIONS.reject.size).toBe("tells");
    expect(PROPOSAL_ACTIONS.reject.whoIsTold).toBe("Nobody.");
  });

  it("has unique keys and every answer filled in", () => {
    const all = Object.values(PROPOSAL_ACTIONS);
    expect(new Set(all.map((a) => a.key)).size).toBe(all.length);
    for (const a of all) {
      for (const f of [a.button, a.does, a.whoIsTold, a.undo, a.next, a.finishes]) expect(f.trim()).not.toBe("");
    }
  });
});
