import { describe, expect, it } from "vitest";
import { canSkipCheck, needsCheck } from "@/lib/click-confidence/actions";
import { TALLY_INBOX_ACTIONS } from "@/lib/click-confidence/tally-inbox-actions";

const actions = Object.values(TALLY_INBOX_ACTIONS);

describe("click confidence rules", () => {
  it("safe clicks get a tip only, amber and red get a check box", () => {
    expect(needsCheck("safe")).toBe(false);
    expect(needsCheck("tells")).toBe(true);
    expect(needsCheck("final")).toBe(true);
  });

  it("only amber checks can be switched off", () => {
    expect(canSkipCheck("tells")).toBe(true);
    expect(canSkipCheck("final")).toBe(false);
    expect(canSkipCheck("safe")).toBe(false);
  });
});

describe("Tally Inbox action text", () => {
  it("every action answers all five questions", () => {
    for (const a of actions) {
      for (const field of ["button", "does", "whoIsTold", "undo", "next", "finishes"] as const) {
        expect(a[field].trim(), `${a.key}.${field}`).not.toBe("");
      }
    }
  });

  it("keys are unique, so 'don't show again' never switches off the wrong check", () => {
    const keys = actions.map((a) => a.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("clicks that email the customer are amber or red", () => {
    for (const k of ["sendInvoice", "resendEmail", "replaceInvoice", "bookingSend"] as const) {
      expect(TALLY_INBOX_ACTIONS[k].size, k).not.toBe("safe");
    }
  });

  it("money and no-undo clicks are red", () => {
    expect(TALLY_INBOX_ACTIONS.recordPayment.size).toBe("final");
    expect(TALLY_INBOX_ACTIONS.markAccounted.size).toBe("final");
    expect(TALLY_INBOX_ACTIONS.uploadCreditNote.size).toBe("final");
  });
});
