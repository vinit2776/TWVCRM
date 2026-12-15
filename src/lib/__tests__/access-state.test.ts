import { describe, it, expect } from "vitest";
import { accessState } from "../access-state";

const fp = { fingerprint: true, card: false };
const both = { fingerprint: true, card: true };
const cardOnly = { fingerprint: false, card: true };

describe("accessState", () => {
  it("never shows the word provisioned", () => {
    for (const c of [fp, both, cardOnly, null]) {
      expect(accessState({ status: "provisioned", caps: c }).label.toLowerCase()).not.toContain("provision");
    }
  });

  it("says what is missing for someone on the door with no credential", () => {
    expect(accessState({ status: "provisioned", caps: fp })).toMatchObject({ label: "On the door, fingerprint not enrolled", next: "Enroll the fingerprint at the reader", tone: "todo" });
    expect(accessState({ status: "provisioned", caps: cardOnly }).next).toBe("Issue an NFC card");
    expect(accessState({ status: "provisioned", caps: both }).next).toMatch(/fingerprint.*or add a card/);
  });

  it("asks for a confirming scan until the first entry, then nothing", () => {
    expect(accessState({ status: "biometric_enrolled", caps: fp }).next).toMatch(/scan at the door/);
    expect(accessState({ status: "biometric_enrolled", caps: fp, firstAccess: true })).toMatchObject({ next: null, tone: "good" });
  });

  it("treats a card as optional next to a fingerprint, and a fingerprint as optional next to a card", () => {
    expect(accessState({ status: "biometric_enrolled", caps: both, firstAccess: true }).next).toMatch(/card can be added/);
    expect(accessState({ status: "card_enrolled", caps: both, firstAccess: true }).next).toMatch(/fingerprint can be added/);
  });

  it("covers not issued, pending, blocked and unknown states", () => {
    expect(accessState({ status: "not_issued" }).next).toMatch(/People & Access/);
    expect(accessState({ status: "pending" }).label).toBe("Not on the door yet");
    expect(accessState({ status: "blocked" })).toMatchObject({ tone: "bad" });
    expect(accessState({ status: "some_new_state" }).label).toBe("some new state");
  });
});
