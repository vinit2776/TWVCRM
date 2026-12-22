import { describe, expect, it } from "vitest";
import { caseAddendumNextStep, type CaseAddendumFacts } from "@/lib/click-confidence/case-addendum-next-step";

const NOW = new Date("2026-12-15T10:00:00Z");
const base: CaseAddendumFacts = {
  status: "draft", ref: "ADD-1", statusSince: "2026-12-14T10:00:00Z", decidedAt: null, signedCopyIn: false,
  fee: { feeAmount: 1000 },
};
const cur = (f: CaseAddendumFacts) => caseAddendumNextStep(f, NOW).steps.find((s) => s.status === "current")?.label.replace("\n", " ");

describe("caseAddendumNextStep", () => {
  it("draft: Sales finishes and submits, never late", () => {
    const n = caseAddendumNextStep(base, NOW);
    expect(n.actor).toBe("sales");
    expect(cur(base)).toBe("Drafted");
    expect(n.late).toBe(false);
    expect(n.stepsLeft).toBe(5);
  });
  it("sent back: quotes the note", () => {
    const n = caseAddendumNextStep({ ...base, status: "changes_requested", decisionNote: "Fix the GSTIN" }, NOW);
    expect(n.waitingOn).toContain("Fix the GSTIN");
  });
  it("waiting for approval: a sales rep, manager or admin; late after 2 days", () => {
    const f = { ...base, status: "pending_approval", statusSince: "2026-12-12T10:00:00Z" };
    const n = caseAddendumNextStep(f, NOW);
    expect(n.actor).toBe("sales_approver");
    expect(cur(f)).toBe("Approved");
    expect(n.late).toBe(true);
  });
  it("approved, nothing in yet: Sales gets the signed copy and the fee is mentioned", () => {
    const f = { ...base, status: "approved", decidedAt: "2026-12-14T10:00:00Z", fee: { feeAmount: 1000, invoiceStatus: "sent" } };
    const n = caseAddendumNextStep(f, NOW);
    expect(n.actor).toBe("sales");
    expect(n.waitingOn).toContain("1,180");
    expect(cur(f)).toBe("Fee and signed copy");
  });
  it("fee invoice raised but not sent: the next step is sending the link", () => {
    const f = { ...base, status: "approved", fee: { feeAmount: 1000, invoiceStatus: "draft" } };
    const n = caseAddendumNextStep(f, NOW);
    expect(n.actor).toBe("sales");
    expect(n.waitingOn).toContain("send the customer");
    expect(n.waitingOn).toContain("fee link");
  });
  it("a reported payment goes to accounts first", () => {
    const f = { ...base, status: "approved", fee: { feeAmount: 1000, invoiceStatus: "sent", reported: true } };
    expect(caseAddendumNextStep(f, NOW).actor).toBe("accounts");
  });
  it("signed copy in, fee unpaid: the customer pays, and an admin may stamp meanwhile", () => {
    const f = { ...base, status: "signed", signedCopyIn: true, fee: { feeAmount: 1000, invoiceStatus: "sent" } };
    const n = caseAddendumNextStep(f, NOW);
    expect(n.actor).toBe("customer");
    expect(n.youCan).toContain("stamp and seal");
  });
  it("fee raised failed: Sales raises it", () => {
    const f = { ...base, status: "signed", signedCopyIn: true, fee: { feeAmount: 1000 } };
    expect(caseAddendumNextStep(f, NOW).waitingOn).toContain("raise");
  });
  it("fee confirmed and signed copy in: an admin stamps and seals", () => {
    const f = { ...base, status: "signed", signedCopyIn: true, fee: { feeAmount: 1000, invoiceStatus: "paid" } };
    const n = caseAddendumNextStep(f, NOW);
    expect(n.actor).toBe("admin");
    expect(cur(f)).toBe("Stamped and sealed");
  });
  it("a waived fee counts as settled", () => {
    const f = { ...base, status: "signed", signedCopyIn: true, fee: { feeAmount: 1000, feeWaivedAt: "2026-12-14" } };
    expect(caseAddendumNextStep(f, NOW).actor).toBe("admin");
  });
  it("sealed with the fee still open: Apply waits and the fee is named", () => {
    const f = { ...base, status: "sealed", signedCopyIn: true, fee: { feeAmount: 1000, invoiceStatus: "sent" } };
    const n = caseAddendumNextStep(f, NOW);
    expect(n.actor).toBe("customer");
    expect(n.waitingOn).toContain("Apply waits");
    expect(cur(f)).toBe("Fee and signed copy");
  });
  it("sealed and the fee settled: an admin applies", () => {
    const f = { ...base, status: "sealed", signedCopyIn: true, fee: { feeAmount: 1000, invoiceStatus: "paid" } };
    const n = caseAddendumNextStep(f, NOW);
    expect(n.actor).toBe("admin");
    expect(cur(f)).toBe("Applied");
  });
  it("an admin override opens the gate", () => {
    const f = { ...base, status: "sealed", signedCopyIn: true, fee: { feeAmount: 1000, invoiceStatus: "sent", feeOverrideAt: "2026-12-14" } };
    expect(cur(f)).toBe("Applied");
  });
  it("applied is finished, withdrawn is stopped", () => {
    expect(caseAddendumNextStep({ ...base, status: "applied" }, NOW).finished).toBe(true);
    const w = caseAddendumNextStep({ ...base, status: "withdrawn" }, NOW);
    expect(w.stopped).toBe(true);
    expect(w.finished).toBe(false);
  });
});
