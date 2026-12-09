import { describe, it, expect } from "vitest";
import { parseReminderMode, reminderText, stuckItem, type StuckRequest } from "@/lib/task-spend-reminders";
import type { SpendBill, SpendPerson } from "@/lib/task-spend";

const people: SpendPerson[] = [
  { id: "a", full_name: "Admin One", role: "admin" },
  { id: "m", full_name: "Manager One", role: "manager" },
  { id: "o", full_name: "Office One", role: "office_admin" },
  { id: "ac", full_name: "Accounts One", role: "accounts" },
  { id: "f", full_name: "Facility One", role: "fms" },
];
const now = new Date("2026-12-10T10:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86400000).toISOString();
const ctx = { people, threshold: 20000, now };

const req = (over: Partial<StuckRequest> = {}): StuckRequest => ({
  id: "1", pr_number: "PR-1", status: "submitted", total_estimated_amount: 8500, requested_by: "f",
  spend_po_required: null, created_at: daysAgo(0), ...over,
});
const bill = (over: Partial<SpendBill> = {}): SpendBill => ({
  id: "b", bill_number: "VB-1", approval_status: "pending", payment_status: "unpaid", total_amount: 8500, amount_paid: 0,
  created_at: daysAgo(0), ...over,
});

describe("parseReminderMode", () => {
  it("falls back to a dry run for anything unknown", () => {
    expect(parseReminderMode("live")).toBe("live");
    expect(parseReminderMode("off")).toBe("off");
    expect(parseReminderMode(undefined)).toBe("dry_run");
    expect(parseReminderMode("LIVE ")).toBe("dry_run");
  });
});

describe("stuckItem", () => {
  it("is quiet for a day, then nudges the approvers, then the admins", () => {
    expect(stuckItem(req({ created_at: daysAgo(0) }), ctx)?.overdue).toBe(false);
    const one = stuckItem(req({ created_at: daysAgo(1) }), ctx)!;
    expect(one.overdue).toBe(true);
    expect(one.rung).toBe(1);
    expect(one.recipients.map((p) => p.id).sort()).toEqual(["a", "m"]);
    const two = stuckItem(req({ created_at: daysAgo(2) }), ctx)!;
    expect(two.rung).toBe(2);
    expect(two.recipients.map((p) => p.id)).toEqual(["a"]);
  });

  it("never sends the requester their own approval", () => {
    const item = stuckItem(req({ requested_by: "a", created_at: daysAgo(3) }), ctx)!;
    expect(item.recipients.map((p) => p.id)).not.toContain("a");
  });

  it("returns a rejection to the requester", () => {
    const item = stuckItem(req({ status: "rejected", approved_at: daysAgo(2) }), ctx)!;
    expect(item.stage).toBe("sent_back");
    expect(item.recipients.map((p) => p.id)).toEqual(["f"]);
  });

  it("waits three days after the work is resolved for a bill to be added", () => {
    const base = req({ status: "approved", spend_po_required: false, approved_at: daysAgo(10) });
    expect(stuckItem(base, { ...ctx, issueResolvedAt: daysAgo(1) })?.overdue).toBe(false);
    const item = stuckItem(base, { ...ctx, issueResolvedAt: daysAgo(4) })!;
    expect(item.stage).toBe("bill_to_add");
    expect(item.days).toBe(4);
    expect(item.overdue).toBe(true);
    expect(item.recipients.map((p) => p.id)).toEqual(["o"]);
  });

  it("follows the bill: admin to approve, accounts to pay, nothing once paid", () => {
    const approved = (b: SpendBill[]) => stuckItem(req({ status: "approved", spend_po_required: false, approved_at: daysAgo(9), bills: b }), ctx);
    expect(approved([bill({ created_at: daysAgo(2) })])?.stage).toBe("bill_to_approve");
    expect(approved([bill({ created_at: daysAgo(2) })])?.recipients.map((p) => p.id)).toEqual(["a"]);
    const pay = approved([bill({ approval_status: "approved", approved_at: daysAgo(3), payment_batch_date: daysAgo(2).slice(0, 10) })])!;
    expect(pay.stage).toBe("bill_to_pay");
    expect(pay.recipients.map((p) => p.id)).toEqual(["ac"]);
    expect(approved([bill({ approval_status: "approved", amount_paid: 8500, payment_status: "paid" })])).toBeNull();
  });

  it("chases a staff claim to accounts after two days", () => {
    const claim = req({
      status: "approved", spend_po_required: false, spend_paid_on: "2026-12-08", spend_paid_by: "staff",
      spend_paid_staff_id: "f", spend_claim_amount: 5000, spend_recorded_at: daysAgo(2),
    });
    const item = stuckItem(claim, ctx)!;
    expect(item.stage).toBe("claim_to_repay");
    expect(item.overdue).toBe(true);
    expect(item.recipients.map((p) => p.id)).toEqual(["ac"]);
    expect(stuckItem({ ...claim, spend_recorded_at: daysAgo(1) }, ctx)?.overdue).toBe(false);
  });

  it("ignores withdrawn and finished spends", () => {
    expect(stuckItem(req({ status: "cancelled" }), ctx)).toBeNull();
    expect(stuckItem(req({ status: "approved", spend_paid_on: "2026-12-01", spend_paid_by: "company" }), ctx)).toBeNull();
  });
});

describe("petty cash expense", () => {
  const approved = (petty: StuckRequest["petty"]) =>
    stuckItem(req({ status: "approved", spend_po_required: false, approved_at: daysAgo(9), petty }), ctx);
  const entry = (over = {}) => ({ id: "e", entry_number: "PCE-1", status: "pending_manager", amount: 3000, created_at: daysAgo(2), ...over });

  it("chases the manager, then accounts for the second approval", () => {
    const one = approved([entry()])!;
    expect(one.stage).toBe("petty_to_approve");
    expect(one.overdue).toBe(true);
    expect(one.recipients.map((p) => p.id).sort()).toEqual(["a", "m"]);
    expect(approved([entry({ status: "pending_admin" })])!.recipients.map((p) => p.id).sort()).toEqual(["a", "ac"]);
  });

  it("is quiet once the expense is approved, and ignores rejected or withdrawn ones", () => {
    expect(approved([entry({ status: "approved" })])).toBeNull();
    expect(approved([entry({ status: "rejected" })])?.stage).toBe("bill_to_add");
    expect(approved([entry({ withdrawn_at: daysAgo(1) })])?.stage).toBe("bill_to_add");
  });
});

describe("reminderText", () => {
  it("makes the admin rung a different reminder from the first", () => {
    const base = { label: "Approval waiting", days: 2, nextStep: "Approve or reject" };
    const a = reminderText({ ...base, rung: 1 }, { issueNumber: "FA-1", prNumber: "PR-1", amount: 8500 });
    const b = reminderText({ ...base, rung: 2 }, { issueNumber: "FA-1", prNumber: "PR-1", amount: 8500 });
    expect(a.title).not.toBe(b.title);
    expect(a.body).toMatch(/2 days/);
  });
});
