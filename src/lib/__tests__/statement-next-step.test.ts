import { describe, expect, it } from "vitest";
import { statementNextStep, statementSteps, type StatementFacts } from "@/lib/click-confidence/statement-next-step";

const NOW = new Date("2026-12-15T10:00:00+05:30");
const base: StatementFacts = {
  statementId: "s1",
  status: "finalized",
  handoffState: null,
  paymentStatus: "unpaid",
  billingMode: "proforma_first",
  totalAmount: 41300,
  totalPaid: 0,
  partyName: "Acme Studios",
};

const current = (f: StatementFacts) => statementSteps(f).steps.find((s) => s.status === "current")?.label;

describe("statement steps", () => {
  it("PI-first: an unsent finalized statement is on 'PI sent'", () => {
    expect(current(base)).toBe("PI\nSent");
  });

  it("PI-first: once the PI is out it waits for payment", () => {
    expect(current({ ...base, proformaSentAt: "2026-12-10T10:00:00Z" })).toBe("Collect\nPayment");
  });

  it("matches the inbox tracker for every handoff state", () => {
    expect(current({ ...base, handoffState: "pi_paid_awaiting_gst", paymentStatus: "paid" })).toBe("GST in\nTally");
    expect(current({ ...base, handoffState: "ready_to_send", paymentStatus: "paid" })).toBe("Invoice\nSent");
    expect(current({ ...base, handoffState: "gst_sent", paymentStatus: "paid" })).toBe("Done");
    expect(current({ ...base, billingMode: "gst_direct", handoffState: "gst_sent_awaiting_payment" })).toBe("Collect\nPayment");
  });
});

describe("what's left", () => {
  it("draft: Accounts or Sales finalize it, not late on day one", () => {
    const n = statementNextStep({ ...base, status: "draft", since: "2026-12-14T10:00:00+05:30" }, NOW);
    expect(n.actor).toBe("billing");
    expect(n.late).toBe(false);
  });

  it("draft goes late after 3 days", () => {
    const n = statementNextStep({ ...base, status: "draft", since: "2026-12-11T09:00:00+05:30" }, NOW);
    expect(n.late).toBe(true);
  });

  it("customer payment is late only after the due date", () => {
    const sent = { ...base, proformaSentAt: "2026-12-01T10:00:00Z", since: "2026-12-01T10:00:00Z" };
    const notYet = statementNextStep({ ...sent, dueDate: "2026-12-20" }, NOW);
    expect(notYet.actor).toBe("customer");
    expect(notYet.late).toBe(false);
    expect(notYet.waitingOn).toContain("₹41,300");

    const overdue = statementNextStep({ ...sent, dueDate: "2026-12-10" }, NOW);
    expect(overdue.late).toBe(true);
    expect(overdue.ageText).toMatch(/past the due date/);

    const noDue = statementNextStep(sent, NOW);
    expect(noDue.late).toBe(false);
  });

  it("our-side steps go late after 48 hours and link to the inbox row", () => {
    const n = statementNextStep({ ...base, handoffState: "pi_paid_awaiting_gst", paymentStatus: "paid", since: "2026-12-12T10:00:00+05:30" }, NOW);
    expect(n.actor).toBe("accounts");
    expect(n.late).toBe(true);
    expect(n.action?.href).toBe("/accounting/inbox?open=s1");
  });

  it("finished and voided statements have nothing left", () => {
    expect(statementNextStep({ ...base, handoffState: "complete", paymentStatus: "paid" }, NOW).finished).toBe(true);
    expect(statementNextStep({ ...base, isVoided: true }, NOW).finished).toBe(true);
    expect(statementNextStep({ ...base, writtenOff: true }, NOW).finished).toBe(true);
    expect(statementNextStep({ ...base, status: "discarded" }, NOW).finished).toBe(true);
  });

  it("a hold or a cancellation comes before the normal flow", () => {
    expect(statementNextStep({ ...base, isHeld: true, holdReason: "dispute" }, NOW).actor).toBe("approver");
    expect(statementNextStep({ ...base, handoffState: "gst_sent", cancellationRequested: true }, NOW).waitingOn).toMatch(/credit note/);
  });

  it("paid with no Tally step yet waits on Accounts for the GST invoice, not the proforma", () => {
    const n = statementNextStep({ ...base, paymentStatus: "paid" }, NOW);
    expect(n.actor).toBe("accounts");
    expect(n.waitingOn).toMatch(/GST invoice/);
  });

  it("the balance accounts for part payments", () => {
    const n = statementNextStep({ ...base, handoffState: "gst_sent_awaiting_payment", billingMode: "gst_direct", totalPaid: 11300 }, NOW);
    expect(n.waitingOn).toContain("₹30,000");
  });
});
