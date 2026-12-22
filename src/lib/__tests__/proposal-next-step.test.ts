import { describe, expect, it } from "vitest";
import { proposalNextStep, type ProposalFacts } from "@/lib/click-confidence/proposal-next-step";

const NOW = new Date("2026-12-15T10:00:00Z");
const base: ProposalFacts = {
  status: "sent",
  customer: "Bluebird Studio",
  createdAt: "2026-12-10T10:00:00Z",
  sentAt: "2026-12-13T10:00:00Z",
  viewedAt: null,
  depositStatus: "pending",
  depositToCollect: 60000,
  firstInvoiceStatus: "pending",
};
const current = (f: ProposalFacts) =>
  proposalNextStep(f, NOW).steps.find((s) => s.status === "current")?.label.replace("\n", " ");

describe("proposalNextStep", () => {
  it("draft: Sales sends it, never late", () => {
    const n = proposalNextStep({ ...base, status: "draft", sentAt: null }, NOW);
    expect(n.actor).toBe("sales");
    expect(current({ ...base, status: "draft", sentAt: null })).toBe("Sent");
    expect(n.late).toBe(false);
    expect(n.stepsLeft).toBe(5);
  });

  it("sent, not opened: the customer; late after 3 days", () => {
    const n = proposalNextStep(base, NOW);
    expect(n.actor).toBe("customer");
    expect(n.waitingOn).toMatch(/Bluebird Studio to open/);
    expect(n.late).toBe(false);
    expect(proposalNextStep({ ...base, sentAt: "2026-12-11T09:00:00Z" }, NOW).late).toBe(true);
  });

  it("not opened but already accepted or chased for money: skips the open step", () => {
    const accepted = { ...base, status: "sent", sentAt: "2026-10-08T10:00:00Z", acceptedAt: "2026-10-29T10:00:00Z" };
    expect(current(accepted)).not.toBe("Opened");
    expect(proposalNextStep(accepted, NOW).waitingOn).not.toMatch(/to open/);
    const asked = { ...base, status: "sent", sentAt: "2026-10-08T10:00:00Z", depositRequestedAt: "2026-10-09T10:00:00Z" };
    expect(current(asked)).toBe("Deposit paid");
    expect(proposalNextStep(asked, NOW).waitingOn).toMatch(/deposit/);
  });

  it("opened, deposit not asked for: Sales asks for it", () => {
    const f = { ...base, status: "viewed", viewedAt: "2026-12-14T10:00:00Z" };
    const n = proposalNextStep(f, NOW);
    expect(n.actor).toBe("sales");
    expect(n.waitingOn).toMatch(/₹60,000 deposit/);
    expect(current(f)).toBe("Deposit paid");
  });

  it("deposit asked for 9 days ago: the customer, late", () => {
    const n = proposalNextStep({ ...base, status: "viewed", viewedAt: "2026-12-05T10:00:00Z", depositRequestedAt: "2026-12-06T10:00:00Z" }, NOW);
    expect(n.actor).toBe("customer");
    expect(n.late).toBe(true);
    expect(n.ageText).toBe("Waiting 9 days on The customer");
  });

  it("no deposit needed: goes straight to the first invoice", () => {
    const f = { ...base, status: "viewed", viewedAt: "2026-12-14T10:00:00Z", depositStatus: "not_required", depositToCollect: 0 };
    expect(current(f)).toBe("First invoice paid");
    expect(proposalNextStep(f, NOW).waitingOn).toMatch(/send the first month's proforma/);
  });

  it("a deposit credit that covers it all counts as paid", () => {
    const f = { ...base, status: "viewed", viewedAt: "2026-12-14T10:00:00Z", depositToCollect: 0 };
    expect(current(f)).toBe("First invoice paid");
  });

  it("first invoice sent and part paid: says what is left", () => {
    const n = proposalNextStep({ ...base, status: "viewed", viewedAt: "2026-12-04T10:00:00Z", depositStatus: "paid",
      firstInvoiceSentAt: "2026-12-05T10:00:00Z", firstInvoiceReceived: 20000, firstInvoiceBalance: 5000 }, NOW);
    expect(n.actor).toBe("customer");
    expect(n.waitingOn).toMatch(/₹20,000 has arrived; ₹5,000 is left/);
    expect(n.late).toBe(true);
  });

  it("first invoice paid, deposit not: asks for the deposit, not the contract", () => {
    const f = { ...base, status: "viewed", viewedAt: "2026-12-14T10:00:00Z", firstInvoiceStatus: "paid", depositRequestedAt: "2026-12-14T10:00:00Z" };
    expect(current(f)).toBe("Deposit paid");
    expect(proposalNextStep(f, NOW).steps.find((s) => s.label.startsWith("First"))?.status).toBe("done");
  });

  it("both paid, no contract: Sales makes it; late 2 days after the last payment", () => {
    const f = { ...base, status: "accepted", viewedAt: "2026-12-01T10:00:00Z", depositStatus: "paid", firstInvoiceStatus: "paid",
      depositPaidAt: "2026-12-05T10:00:00Z", firstInvoicePaidAt: "2026-12-11T10:00:00Z" };
    const n = proposalNextStep(f, NOW);
    expect(n.actor).toBe("sales");
    expect(n.youCan).toBe("Press Create Contract.");
    expect(n.ageText).toBe("Waiting 4 days on Sales");
    expect(n.late).toBe(true);
    expect(n.stepsLeft).toBe(1);
  });

  it("both paid by hand but not accepted: Sales presses Accept", () => {
    const n = proposalNextStep({ ...base, status: "viewed", viewedAt: "2026-12-01T10:00:00Z", depositStatus: "paid", firstInvoiceStatus: "paid" }, NOW);
    expect(n.youCan).toMatch(/^Press Accept/);
  });

  it("contract made but first invoice unpaid: still waits on the invoice", () => {
    const f = { ...base, status: "accepted", viewedAt: "2026-12-01T10:00:00Z", depositStatus: "paid",
      firstInvoiceSentAt: "2026-12-12T10:00:00Z", contract: { id: "c1", number: "TWV-C-0150" } };
    expect(current(f)).toBe("First invoice paid");
  });

  it("all done: finished, linked to the contract", () => {
    const n = proposalNextStep({ ...base, status: "accepted", viewedAt: "2026-12-01T10:00:00Z", depositStatus: "paid", firstInvoiceStatus: "paid",
      contract: { id: "c1", number: "TWV-C-0141", createdAt: "2026-12-02T10:00:00Z" } }, NOW);
    expect(n.finished).toBe(true);
    expect(n.waitingOn).toMatch(/^Nothing left\. Contract TWV-C-0141 was made from this proposal on 2 Dec 2026\./);
    expect(n.action?.href).toBe("/contracts/c1");
  });

  it("rejected, expired and superseded are stopped", () => {
    expect(proposalNextStep({ ...base, status: "rejected", rejectionReason: "Too far" }, NOW).waitingOn).toMatch(/rejected \(Too far\)/);
    expect(proposalNextStep({ ...base, status: "expired" }, NOW).stopped).toBe(true);
    const sup = proposalNextStep({ ...base, status: "superseded", supersededBy: "p2" }, NOW);
    expect(sup.stopped).toBe(true);
    expect(sup.action?.href).toBe("/proposals/p2");
    const wd = proposalNextStep({ ...base, status: "withdrawn", withdrawalReason: "Duplicate of PROP-0223" }, NOW);
    expect(wd.stopped).toBe(true);
    expect(wd.waitingOn).toMatch(/withdrawn \(Duplicate of PROP-0223\).*can't be revived/);
    expect(proposalNextStep({ ...base, status: "withdrawn", withdrawnRefundDue: 75000 }, NOW).waitingOn).toMatch(/75,000 received on it must be refunded/);
  });
});
