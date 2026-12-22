import { describe, expect, it } from "vitest";
import { contractNextStep, type ContractFacts } from "@/lib/click-confidence/contract-next-step";

const NOW = new Date("2026-12-15T10:00:00Z");
const base: ContractFacts = {
  status: "draft",
  displayStatus: "draft",
  customer: "Harbour Labs",
  createdAt: "2026-12-10T10:00:00Z",
  startDate: "2027-01-01",
  endDate: "2027-12-31",
  signed: false,
  leegalityStarted: false,
  activationBlockers: [],
  renewalDeclined: false,
  exitOpen: false,
};
const current = (f: ContractFacts) =>
  contractNextStep(f, NOW).steps.find((s) => s.status === "current")?.label.replace("\n", " ");

describe("contractNextStep", () => {
  it("draft: Sales sends it for signing, never late", () => {
    const n = contractNextStep(base, NOW);
    expect(n.actor).toBe("sales");
    expect(current(base)).toBe("Sent to sign");
    expect(n.late).toBe(false);
    expect(n.stepsLeft).toBe(4);
  });

  it("draft with a special clause pending: names the block", () => {
    const n = contractNextStep({ ...base, sendBlockedReason: "the special clause needs approval." }, NOW);
    expect(n.actor).toBe("approver");
    expect(n.waitingOn).toMatch(/Sending is blocked/);
  });

  it("draft with a signed copy attached: an admin or manager marks it accepted", () => {
    const f = { ...base, signed: true };
    expect(contractNextStep(f, NOW).actor).toBe("approver");
    expect(current(f)).toBe("Accepted");
  });

  it("sent in Leegality, not signed: the customer; late after 7 days", () => {
    const f = { ...base, status: "sent", displayStatus: "sent", leegalityStarted: true, sentAt: "2026-12-10T10:00:00Z" };
    const n = contractNextStep(f, NOW);
    expect(n.actor).toBe("customer");
    expect(n.waitingOn).toMatch(/Harbour Labs to sign in Leegality/);
    expect(current(f)).toBe("Signed");
    expect(n.late).toBe(false);
    expect(contractNextStep({ ...f, sentAt: "2026-12-07T09:00:00Z" }, NOW).late).toBe(true);
  });

  it("Leegality request expired: Sales sends it again", () => {
    const n = contractNextStep({ ...base, status: "sent", displayStatus: "sent", leegalityStarted: true, leegalityStatus: "EXPIRED", sentAt: "2026-12-10T10:00:00Z" }, NOW);
    expect(n.actor).toBe("sales");
    expect(n.waitingOn).toMatch(/expired/);
  });

  it("emailed, not signed: asks for the signed copy", () => {
    const n = contractNextStep({ ...base, status: "viewed", displayStatus: "viewed", sentAt: "2026-12-12T10:00:00Z" }, NOW);
    expect(n.waitingOn).toMatch(/emailed/);
    expect(n.youCan).toMatch(/upload/);
  });

  it("signed but still Sent: Sales presses Accept; late after 2 days or past the start date", () => {
    const f = { ...base, status: "sent", displayStatus: "sent", signed: true, signedAt: "2026-12-14T10:00:00Z", leegalityStarted: true, leegalityStatus: "COMPLETED" };
    const n = contractNextStep(f, NOW);
    expect(n.actor).toBe("sales");
    expect(n.waitingOn).toMatch(/Accept/);
    expect(current(f)).toBe("Accepted");
    expect(n.late).toBe(false);
    expect(contractNextStep({ ...f, signedAt: "2026-12-12T09:00:00Z" }, NOW).late).toBe(true);
    expect(contractNextStep({ ...f, startDate: "2026-12-14" }, NOW).late).toBe(true);
  });

  it("accepted with blockers: lists them, first one's owner acts", () => {
    const f: ContractFacts = {
      ...base, status: "accepted", displayStatus: "accepted", signed: true, acceptedAt: "2026-12-14T10:00:00Z",
      proposal: { id: "p1", number: "PROP-0412" },
      activationBlockers: [
        { actor: "customer", text: "the security deposit on PROP-0412 is paid" },
        { actor: "customer", text: "the KYC documents are in (3 of 7)" },
      ],
    };
    const n = contractNextStep(f, NOW);
    expect(n.actor).toBe("customer");
    expect(n.waitingOn).toBe("Can't activate until the security deposit on PROP-0412 is paid; the KYC documents are in (3 of 7).");
    expect(n.action?.href).toBe("/proposals/p1");
    expect(current(f)).toBe("Activated");
    expect(n.stepsLeft).toBe(1);
  });

  it("accepted without a signed copy: Signed stays unticked, and it asks for the copy", () => {
    const n = contractNextStep({ ...base, status: "accepted", displayStatus: "accepted", signed: false, acceptedAt: "2026-12-14T10:00:00Z" }, NOW);
    expect(n.steps[1].status).toBe("pending");
    expect(n.steps[3].status).toBe("current");
    expect(n.youCan).toMatch(/Upload the signed copy/);
    expect(n.stepsLeft).toBe(2);
  });

  it("accepted, nothing blocks: Sales activates", () => {
    const n = contractNextStep({ ...base, status: "accepted", displayStatus: "accepted", signed: true, acceptedAt: "2026-12-14T10:00:00Z" }, NOW);
    expect(n.actor).toBe("sales");
    expect(n.youCan).toMatch(/Activate/);
    expect(n.late).toBe(false);
  });

  it("active, renewal not open: a blue Running line with the dates", () => {
    const n = contractNextStep({ ...base, status: "active", displayStatus: "active", endDate: "2027-03-31" }, NOW);
    expect(n.info).toBe(true);
    expect(n.waitingOn).toMatch(/Running\. Ends 31 Mar 2027\. Renewal opens 14 Feb 2027/);
  });

  it("active, renewal window open: Sales decides; late 15 days before the end", () => {
    const f = { ...base, status: "active", displayStatus: "active", endDate: "2027-01-16" };
    const n = contractNextStep(f, NOW);
    expect(n.flowLabel).toBe("Renewal");
    expect(n.actor).toBe("sales");
    expect(n.late).toBe(false);
    expect(n.ageText).toMatch(/ends in 32 days/);
    expect(contractNextStep({ ...f, endDate: "2026-12-28" }, NOW).late).toBe(true);
  });

  it("renewal declined: no decision asked for", () => {
    const n = contractNextStep({ ...base, status: "active", displayStatus: "active", endDate: "2027-01-16", renewalDeclined: true }, NOW);
    expect(n.info).toBe(true);
    expect(n.waitingOn).toMatch(/Renewal declined/);
    const past = contractNextStep({ ...base, id: "c1", status: "active", displayStatus: "active", endDate: "2026-11-11", renewalDeclined: true, exitOpen: true }, NOW);
    expect(past.waitingOn).toMatch(/has passed/);
    expect(past.action?.href).toBe("/contracts/c1/exit");
  });

  it("renewal in progress and renewed link to the renewal contract", () => {
    const child = { id: "c2", number: "TWV-C-0201", status: "draft" };
    const inProgress = contractNextStep({ ...base, status: "renewal_in_progress", displayStatus: "renewal_in_progress", renewalChild: child }, NOW);
    expect(inProgress.info).toBe(true);
    expect(inProgress.action?.href).toBe("/contracts/c2");
    const renewed = contractNextStep({ ...base, status: "renewed", displayStatus: "renewed", renewalChild: child }, NOW);
    expect(renewed.finished).toBe(true);
    expect(renewed.waitingOn).toMatch(/^Nothing left\. Renewed into TWV-C-0201/);
  });

  it("expired without a decision: still asks Sales, late", () => {
    const n = contractNextStep({ ...base, status: "expired", displayStatus: "expired", endDate: "2026-12-01" }, NOW);
    expect(n.actor).toBe("sales");
    expect(n.late).toBe(true);
    expect(n.ageText).toMatch(/ended 14 days ago/);
  });

  it("rejected, withdrawn, terminated and expired-with-exit are stopped", () => {
    expect(contractNextStep({ ...base, status: "rejected", displayStatus: "rejected" }, NOW).stopped).toBe(true);
    expect(contractNextStep({ ...base, status: "terminated", displayStatus: "withdrawn" }, NOW).waitingOn).toMatch(/withdrawn/);
    expect(contractNextStep({ ...base, status: "terminated", displayStatus: "terminated", terminationReason: "moved out" }, NOW).waitingOn).toMatch(/moved out/);
    expect(contractNextStep({ ...base, status: "expired", displayStatus: "expired", exitOpen: true }, NOW).stopped).toBe(true);
  });
});

describe("contractNextStep when e-signing isn't offered", () => {
  it("draft: only mentions Send Agreement", () => {
    const n = contractNextStep({ ...base, eSignOffered: false }, NOW);
    expect(n.youCan).toBe("Press Send Agreement to email it.");
    expect(contractNextStep(base, NOW).youCan).toMatch(/Send for e-Signing/);
  });

  it("emailed and waiting: doesn't suggest e-signing", () => {
    const f = { ...base, status: "sent", displayStatus: "sent", sentAt: "2026-12-10T10:00:00Z", eSignOffered: false };
    expect(contractNextStep(f, NOW).youCan).not.toMatch(/e-Signing/);
  });

  it("expired Leegality request: says to email it instead", () => {
    const f = { ...base, status: "sent", displayStatus: "sent", leegalityStarted: true, leegalityStatus: "EXPIRED", sentAt: "2026-12-10T10:00:00Z", eSignOffered: false };
    const n = contractNextStep(f, NOW);
    expect(n.youCan).not.toMatch(/e-Signing/);
    expect(n.waitingOn).toMatch(/e-signing is off/);
  });
});
