import { describe, it, expect } from "vitest";
import { summarizeAuditEvent } from "../audit-labels";

const bill = (action: string, changes: Record<string, { old: unknown; new: unknown }>) =>
  summarizeAuditEvent({ entity_type: "vendor_bill", action, changes });

describe("summarizeAuditEvent for vendor bill deductions", () => {
  it("shows a claim, and says when it sent an approved bill back", () => {
    expect(bill("create", { deduction_added: { old: null, new: "credit_note ₹18000" } })).toMatchObject({ label: "Deduction claimed", tone: "amber" });
    expect(
      bill("create", {
        deduction_added: { old: null, new: "damage_recovery ₹4500" },
        approval_reset: { old: "approved", new: "pending — deduction added" },
      }).label,
    ).toBe("Deduction claimed — sent back for approval");
  });

  it("shows an accepted decision with its detail", () => {
    const s = bill("update", { deduction_decided: { old: "x", new: "accepted ₹3,000 — estimate supports 2 tiles" } });
    expect(s).toMatchObject({ label: "Deduction accepted", tone: "green", detail: "₹3,000 — estimate supports 2 tiles" });
  });

  it("shows a rejection in red", () => {
    expect(bill("update", { deduction_decided: { old: "x", new: "rejected — vendor disputes it" } })).toMatchObject({
      label: "Deduction rejected", tone: "red",
    });
  });

  it("shows withdrawal, credit note attached and proof added", () => {
    expect(bill("update", { deduction_withdrawn: { old: "credit_note ₹1", new: "withdrawn" } }).label).toBe("Deduction withdrawn");
    expect(bill("update", { deduction_credit_note_attached: { old: null, new: "cn.pdf" } }).label).toBe("Vendor credit note attached");
    expect(bill("update", { deduction_proof_added: { old: null, new: "a.jpg" } }).label).toBe("Deduction proof added");
  });
});
