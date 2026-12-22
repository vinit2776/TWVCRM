import { describe, it, expect } from "vitest";
import { shortcutFor } from "@/lib/case-activation-shortcut";
import { buildActivationView, type ActivationInput, type ActivationStatement } from "@/lib/case-activation";
import { CASE_COMPLIANCE_ROLES } from "@/lib/constants";

const bill: ActivationStatement = {
  id: "s1", statement_number: "BS-1", status: "finalized", payment_status: "unpaid", total_amount: 12980,
  due_date: "2027-01-10", contract_id: null, proposal_id: null, invoice_id: null,
  reminder_count: 0, last_reminder_sent_at: null, cancellation_requested_at: null,
  proforma_sent_at: "2027-01-03T05:00:00Z",
};

const base: ActivationInput = {
  status: "intake_received", aggregatorId: null, billingMethod: null,
  documents: [
    { label: "PAN Card", is_required: true, status: "approved" },
    { label: "Trust Deed", is_required: true, status: "uploaded" },
    { label: "Old form", is_required: true, status: "waived" },
    { label: "Extra", is_required: false, status: "pending" },
  ],
  checks: [{ check_name: "KYC match", status: "pending" }],
  agreementStatus: null, statements: [], termPaid: false, today: "2027-01-05",
};

const view = (over: Partial<ActivationInput> = {}) => buildActivationView({ ...base, ...over });
const req = (v: ReturnType<typeof view>, key: string) => v.requirements?.find((r) => r.key === key);

describe("pending items before activation", () => {
  it("lists what a direct case still needs", () => {
    const v = view();
    expect(req(v, "documents")?.detail).toBe("2 of 3 done. Waiting for Trust Deed.");
    expect(req(v, "invoice")?.state).toBe("pending");
    expect(req(v, "payment")?.state).toBe("waiting");
    expect(v.pendingCount).toBe(7);
    expect(req(v, "activation")?.state).toBe("waiting");
  });

  it("holds signature until a prepaid case is paid", () => {
    const v = view({ aggregatorId: "a", billingMethod: "prepaid", agreementStatus: "draft", statements: [bill] });
    expect(req(v, "delivery")?.state).toBe("done");
    expect(req(v, "signature")).toMatchObject({ state: "waiting", detail: "Cannot be signed until payment is received." });
  });

  it("asks a postpaid case for no payment", () => {
    const v = view({ aggregatorId: "a", billingMethod: "postpaid", agreementStatus: "draft" });
    expect(req(v, "payment")).toBeUndefined();
    expect(req(v, "signature")?.state).toBe("pending");
    expect(v.billingNote).toMatch(/does not hold activation/);
  });

  it("is ready only when everything is done", () => {
    const v = view({
      documents: [], checks: [{ check_name: "KYC", status: "waived" }], agreementStatus: "executed",
      statements: [{ ...bill, payment_status: "paid" }], termPaid: true,
    });
    expect(v.pendingCount).toBe(0);
    expect(req(v, "activation")?.state).toBe("pending");
    expect(v.reminders).toEqual([]);
  });

  it("drops the checklist once the case is live but keeps money owed", () => {
    const v = view({ status: "active", statements: [bill] });
    expect(v.requirements).toBeNull();
    expect(v.reminders).toHaveLength(1);
  });
});

describe("payment reminders", () => {
  const linked = { ...bill, proposal_id: "p1" };
  const first = (s: ActivationStatement, today = "2027-01-05") => view({ statements: [s], today }).reminders[0];

  it("says when an invoice linked only to the case cannot be reminded", () => {
    expect(first(bill).state).toBe("not_covered");
  });

  it("waits for delivery", () => {
    expect(first({ ...linked, proforma_sent_at: null }).state).toBe("on_hold");
  });

  it("gives the next date, then reports one as due", () => {
    expect(first(linked).message).toBe("Next automatic reminder on 10 Jan 2027.");
    expect(first(linked, "2027-01-12")).toMatchObject({ state: "due", daysOverdue: 2 });
  });

  it("ignores paid and cancelled invoices", () => {
    expect(view({ statements: [{ ...bill, payment_status: "paid" }] }).reminders).toEqual([]);
    expect(view({ statements: [{ ...bill, cancellation_requested_at: "2027-01-04" }] }).reminders).toEqual([]);
  });
});

describe("compliance roles", () => {
  it.each(["sales_rep", "coordinator"])("includes %s", (role) => {
    expect(CASE_COMPLIANCE_ROLES).toContain(role);
  });
});

describe("shortcuts", () => {
  const go = (v: ReturnType<typeof view>, key: string) => shortcutFor(v.requirements!, req(v, key)!);

  it("takes a pending item to its own place and a waiting one to its blocker", () => {
    const v = view();
    expect(go(v, "compliance")).toBe("compliance");
    expect(go(v, "payment")).toBe("billing");
    expect(go(v, "delivery")).toBe("billing");
  });

  it("sends a signature held for money to billing", () => {
    const v = view({ aggregatorId: "a", billingMethod: "prepaid", agreementStatus: "draft", statements: [bill] });
    expect(go(v, "signature")).toBe("billing");
  });

  it("offers the status change once only activation is left", () => {
    const v = view({ documents: [], checks: [], agreementStatus: "executed", statements: [{ ...bill, payment_status: "paid" }], termPaid: true });
    expect(go(v, "activation")).toBe("status");
    expect(go(v, "documents")).toBeNull();
  });
});

describe("a case invoice under Virtual Office reminders", () => {
  const own = { ...bill, contract_id: null, proposal_id: null, invoice_id: null, due_date: "2027-01-10", created_at: "2027-01-02T00:00:00Z" };
  const state = (voReminders: { mode: "off" | "dry_run" | "live"; goLiveAt: string | null }, s: ActivationStatement = own, today = "2027-01-05") =>
    view({ statements: [{ ...s, proforma_sent_at: "2027-01-02" }], today, voReminders }).reminders[0];

  it("says plainly when nothing is being sent", () => {
    expect(state({ mode: "off", goLiveAt: null })).toMatchObject({ state: "on_hold" });
    expect(state({ mode: "dry_run", goLiveAt: null }).message).toContain("send nothing");
  });
  it("shows when it joins the combined reminder once live", () => {
    const live = { mode: "live" as const, goLiveAt: "2027-01-01" };
    expect(state(live).message).toBe("Joins the combined reminder from 10 Jan 2027.");
    expect(state(live, own, "2027-01-11").state).toBe("due");
  });
  it("waits for sign-off on invoices raised before reminders started", () => {
    const live = { mode: "live" as const, goLiveAt: "2027-01-03" };
    expect(state(live).message).toContain("sign it off");
    expect(state(live, { ...own, reminder_enrolled_at: "2027-01-04" }).state).toBe("scheduled");
  });
});
