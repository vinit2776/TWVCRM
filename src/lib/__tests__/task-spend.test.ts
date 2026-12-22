import { describe, it, expect } from "vitest";
import {
  decisionBlockReason,
  eligibleApprovers,
  headlineRequest,
  isSpendSchemaMissing,
  spendState,
  verbalApproverBlockReason,
  whatsappLink,
  type SpendBill,
  pettyRemaining,
  type SpendPerson,
  type SpendPettyEntry,
  type SpendRequest,
} from "@/lib/task-spend";
import { safeNextPath } from "@/lib/safe-next-path";

const people: SpendPerson[] = [
  { id: "a", full_name: "Admin One", role: "admin" },
  { id: "m", full_name: "Manager One", role: "manager" },
  { id: "o", full_name: "Office One", role: "office_admin" },
  { id: "f", full_name: "Facility One", role: "fms" },
];

const request = (over: Partial<SpendRequest> = {}): SpendRequest => ({
  id: "1",
  pr_number: "PR-1",
  status: "submitted",
  total_estimated_amount: 8500,
  requested_by: "f",
  spend_po_required: null,
  ...over,
});

describe("approvers", () => {
  it("offers managers and admins up to the threshold, admins only above it", () => {
    expect(eligibleApprovers(people, request(), 20000).map((p) => p.id)).toEqual(["a", "m"]);
    expect(eligibleApprovers(people, request({ total_estimated_amount: 20001 }), 20000).map((p) => p.id)).toEqual(["a"]);
  });

  it("never includes the person who raised it", () => {
    expect(eligibleApprovers(people, request({ requested_by: "a" }), 20000).map((p) => p.id)).toEqual(["m"]);
    expect(decisionBlockReason({ id: "a", role: "admin" }, request({ requested_by: "a" }), 20000)).toMatch(/someone else/);
  });

  it("explains why a viewer cannot decide", () => {
    expect(decisionBlockReason({ id: "o", role: "office_admin" }, request(), 20000)).toMatch(/manager or admin/);
    expect(decisionBlockReason({ id: "m", role: "manager" }, request({ total_estimated_amount: 30000 }), 20000)).toMatch(/only an admin/);
    expect(decisionBlockReason({ id: "m", role: "manager" }, request(), 20000)).toBeNull();
  });
});

describe("spendState", () => {
  const ctx = { people, threshold: 20000 };

  it("waits on approvers and knows when that is the viewer", () => {
    const s = spendState(request(), { ...ctx, viewerId: "m" });
    expect(s.bucket).toBe("awaiting_approval");
    expect(s.waitingOnViewer).toBe(true);
  });

  it("says so when nobody can approve", () => {
    const s = spendState(request({ requested_by: "a", total_estimated_amount: 50000 }), ctx);
    expect(s.waitingOn).toMatch(/No one can approve/);
    expect(s.contacts).toEqual([]);
  });

  it("returns a rejected request to its requester", () => {
    const s = spendState(request({ status: "rejected" }), ctx);
    expect(s.waitingOn).toBe("Facility One");
  });

  it("separates PO and no-PO approvals", () => {
    expect(spendState(request({ status: "approved", spend_po_required: true }), ctx).label).toMatch(/PO to issue/);
    expect(spendState(request({ status: "po_created", spend_po_required: true, po_numbers: ["PO-1"] }), ctx).label).toMatch(/PO issued/);
    const noPo = spendState(request({ status: "approved", spend_po_required: false }), ctx);
    expect(noPo.waitingOn).toBe("Office admin");
    expect(noPo.label).toMatch(/bill to add/);
  });
});

describe("petty cash expenses", () => {
  const ctx = { people: [...people, { id: "ac", full_name: "Accounts One", role: "accounts" }], threshold: 20000 };
  const spend = (petty: SpendPettyEntry[]) => spendState(request({ status: "approved", spend_po_required: false, total_estimated_amount: 5000, petty }), ctx);
  const entry = (over: Partial<SpendPettyEntry> = {}): SpendPettyEntry => ({ id: "e", entry_number: "PCE-1", status: "pending_manager", amount: 3000, ...over });

  it("waits on a manager, then on accounts or an admin for the second approval", () => {
    const first = spend([entry()]);
    expect(first.waitingOn).toBe("A manager or admin");
    expect(first.nextStep).toMatch(/PCE-1/);
    const second = spend([entry({ status: "pending_admin" })]);
    expect(second.waitingOn).toBe("Accounts or an admin");
    expect(second.contacts.map((c) => c.id).sort()).toEqual(["a", "ac"]);
  });

  it("is paid once approved, and an unfinished spend returns when the expense is rejected", () => {
    expect(spend([entry({ status: "approved" })]).bucket).toBe("paid");
    expect(spend([entry({ status: "rejected" })]).label).toMatch(/bill to add/);
    expect(spend([entry({ withdrawn_at: "2026-12-01" })]).label).toMatch(/bill to add/);
  });

  it("works out how much petty cash may still cover", () => {
    expect(pettyRemaining(5000, [entry(), entry({ id: "f", amount: 1500, status: "approved" })])).toBe(500);
    expect(pettyRemaining(5000, [entry({ status: "rejected" })])).toBe(5000);
    expect(pettyRemaining(5000, [entry({ amount: 6000 })])).toBe(0);
  });
});

describe("staff claims", () => {
  const ctx = { people: [...people, { id: "ac", full_name: "Accounts One", role: "accounts" }, { id: "s", full_name: "Staff One", role: "fms" }], threshold: 20000 };
  const claimed = (over: Partial<SpendRequest> = {}) =>
    spendState(request({
      status: "approved", spend_po_required: false, total_estimated_amount: 8500,
      spend_paid_on: "2026-12-05", spend_paid_by: "staff", spend_paid_staff_id: "s", spend_claim_amount: 7000, ...over,
    }), ctx);

  it("waits on accounts for the amount claimed, not the amount approved", () => {
    const s = claimed();
    expect(s.bucket).toBe("to_repay");
    expect(s.waitingOn).toBe("Accounts");
    expect(s.label).toMatch(/7,000.*claim to be repaid/);
    expect(s.nextStep).toMatch(/Acc Payables/);
    expect(s.contacts.map((c) => c.id)).toEqual(["ac"]);
  });

  it("is finished once repaid", () => {
    const s = claimed({ spend_repaid_on: "2026-12-08" });
    expect(s.bucket).toBe("paid");
    expect(s.label).toMatch(/7,000.*repaid/);
  });

  it("tells an approved no-PO spend how a staff member can claim it", () => {
    const s = spendState(request({ status: "approved", spend_po_required: false }), ctx);
    expect(s.nextStep).toMatch(/claim it back/);
  });
});

describe("payment status from vendor bills", () => {
  const ctx = { people: [...people, { id: "ac", full_name: "Accounts One", role: "accounts" }], threshold: 20000 };
  const bill = (over: Partial<SpendBill> = {}): SpendBill => ({
    id: "b1", bill_number: "VB-1", approval_status: "pending", payment_status: "unpaid", total_amount: 8500, amount_paid: 0, ...over,
  });
  const approved = (bills: SpendBill[], over: Partial<SpendRequest> = {}) =>
    spendState(request({ status: "approved", spend_po_required: false, bills, ...over }), ctx);

  it("waits on an admin while the bill is unapproved", () => {
    const s = approved([bill()]);
    expect(s.waitingOn).toBe("An admin");
    expect(s.nextStep).toMatch(/VB-1/);
    expect(s.contacts.map((c) => c.id)).toEqual(["a"]);
  });

  it("waits on accounts once approved but unpaid, including part paid", () => {
    expect(approved([bill({ approval_status: "approved" })]).waitingOn).toBe("Accounts");
    expect(approved([bill({ approval_status: "approved", amount_paid: 3000 })]).waitingOn).toBe("Accounts");
  });

  it("is paid only when every bill is paid in full", () => {
    const paid = bill({ approval_status: "approved", amount_paid: 8500, payment_status: "paid" });
    expect(approved([paid]).bucket).toBe("paid");
    expect(approved([paid, bill({ id: "b2", approval_status: "approved", total_amount: 1000 })]).waitingOn).toBe("Accounts");
  });

  it("works the same for a spend that went through a PO", () => {
    const s = approved([bill({ approval_status: "approved" })], { spend_po_required: true, po_numbers: ["PO-1"] });
    expect(s.waitingOn).toBe("Accounts");
  });
});

describe("already paid", () => {
  const withAccounts = [...people, { id: "c", full_name: "Accounts One", role: "accounts" }];
  const ctx = { people: withAccounts, threshold: 20000 };
  const paid = (over: Partial<SpendRequest> = {}) =>
    request({ spend_paid_on: "2026-11-23", spend_paid_by: "company", spend_verbal_approver_id: "m", ...over });

  it("waits only on the person named as having approved it", () => {
    expect(eligibleApprovers(withAccounts, paid(), 20000).map((p) => p.id)).toEqual(["m"]);
    expect(spendState(paid(), ctx).waitingOn).toBe("Manager One");
  });

  it("is finished once confirmed, unless a staff member is owed", () => {
    expect(spendState(paid({ status: "approved" }), ctx).bucket).toBe("paid");
    const owed = spendState(paid({ status: "approved", spend_paid_by: "staff", spend_paid_staff_id: "f" }), ctx);
    expect(owed.bucket).toBe("to_repay");
    expect(owed.contacts.map((c) => c.id)).toEqual(["c"]);
    expect(
      spendState(paid({ status: "approved", spend_paid_by: "staff", spend_repaid_on: "2026-12-01" }), ctx).bucket
    ).toBe("paid");
  });

  it("holds the named approver to the usual limits", () => {
    const manager = { id: "m", role: "manager" };
    expect(verbalApproverBlockReason(manager, { amount: 8500, staffPaidId: null }, 20000)).toBeNull();
    expect(verbalApproverBlockReason(manager, { amount: 30000, staffPaidId: null }, 20000)).toMatch(/admin/);
    expect(verbalApproverBlockReason(manager, { amount: 8500, staffPaidId: "m" }, 20000)).toMatch(/themselves/);
    expect(verbalApproverBlockReason({ id: "o", role: "office_admin" }, { amount: 1, staffPaidId: null }, 20000)).toMatch(/manager or admin/);
  });
});

describe("headlineRequest", () => {
  it("prefers what needs a decision and ignores withdrawn", () => {
    expect(headlineRequest([{ status: "approved" }, { status: "submitted" }])?.status).toBe("submitted");
    expect(headlineRequest([{ status: "cancelled" }])).toBeNull();
  });

  it("puts the request waiting on the viewer ahead of another pending one", () => {
    const list = [{ status: "submitted", mine: false }, { status: "submitted", mine: true }];
    expect(headlineRequest(list, (r) => r.mine)?.mine).toBe(true);
  });
});

describe("whatsappLink", () => {
  it("adds the Indian country code to ten digit numbers", () => {
    expect(whatsappLink("98400 12345", "hi")).toBe("https://wa.me/919840012345?text=hi");
    expect(whatsappLink("+91 98400 12345", "hi")).toBe("https://wa.me/919840012345?text=hi");
    expect(whatsappLink("123", "hi")).toBeNull();
    expect(whatsappLink(null, "hi")).toBeNull();
  });
});

describe("isSpendSchemaMissing", () => {
  it("accepts both Postgres and PostgREST codes", () => {
    for (const code of ["42P01", "42703", "PGRST200", "PGRST204", "PGRST205"]) {
      expect(isSpendSchemaMissing({ code })).toBe(true);
    }
    expect(isSpendSchemaMissing({ code: "23505" })).toBe(false);
  });
});

describe("safeNextPath", () => {
  it("keeps a path on this site", () => {
    expect(safeNextPath("/facility/issues/abc?focus=spend")).toBe("/facility/issues/abc?focus=spend");
  });
  it("rejects other hosts and odd forms", () => {
    for (const bad of ["https://evil.test", "//evil.test", "/\\evil.test", "/\t/evil.test", "/login", "", null]) {
      expect(safeNextPath(bad)).toBe("/dashboard");
    }
  });
});
