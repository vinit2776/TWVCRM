import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readyToActivate } from "@/lib/case-auto-activation";
import type { ActivationInput, ActivationStatement } from "@/lib/case-activation";

const bill = {
  id: "s", statement_number: "BS-1", status: "finalized", payment_status: "paid", total_amount: 100, due_date: "2027-01-10",
  contract_id: null, proposal_id: null, invoice_id: null, reminder_count: 0, last_reminder_sent_at: null,
  cancellation_requested_at: null, proforma_sent_at: "2027-01-02",
} as ActivationStatement;

const done: ActivationInput = {
  status: "paid", aggregatorId: null, billingMethod: "prepaid",
  documents: [{ label: "PAN", is_required: true, status: "approved" }],
  checks: [{ check_name: "x", status: "passed" }],
  agreementStatus: "executed", statements: [bill], termPaid: true, today: "2027-01-05",
};

describe("readyToActivate", () => {
  it("is ready when documents, compliance, invoice, payment and signature are all in", () => {
    expect(readyToActivate(done)).toBe(true);
  });
  it.each([
    ["a document not approved", { documents: [{ label: "PAN", is_required: true, status: "uploaded" }] }],
    ["an open check", { checks: [{ check_name: "x", status: "pending" }] }],
    ["no payment", { termPaid: false, statements: [{ ...bill, payment_status: "unpaid" }] }],
    ["an unsigned agreement", { agreementStatus: "sent_to_client" }],
    ["no agreement", { agreementStatus: null }],
  ])("waits with %s", (_name, over) => {
    expect(readyToActivate({ ...done, ...over } as ActivationInput)).toBe(false);
  });
  it("does not need money for a postpaid case", () => {
    expect(readyToActivate({ ...done, aggregatorId: "a", billingMethod: "postpaid", statements: [], termPaid: false })).toBe(true);
  });
  it("never revives or moves a case that is past activation", () => {
    for (const status of ["active", "lapsed", "renewal_due"]) expect(readyToActivate({ ...done, status })).toBe(false);
  });
  it("does not accept an agreement executed on our stamp alone", () => {
    expect(readyToActivate({ ...done, legacyStampOnly: true } as ActivationInput & { legacyStampOnly: boolean })).toBe(false);
  });
});

// Each event that can be the last one has to ask.
describe("activation triggers", () => {
  it.each([
    "src/lib/billing-payment-settlement.ts",
    "src/lib/send-proforma.ts",
    "src/app/api/cases/[id]/documents/[docId]/review/route.ts",
    "src/app/api/cases/[id]/documents/[docId]/waive/route.ts",
    "src/app/api/cases/[id]/compliance/route.ts",
    "src/lib/case-status-events.ts",
  ])("%s asks", (file) => {
    expect(readFileSync(join(process.cwd(), file), "utf8")).toContain("activateCaseIfReady(");
  });
});
