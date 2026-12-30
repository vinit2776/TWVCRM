import { describe, it, expect } from "vitest";
import { slipLifecycle } from "../petty-cash-lifecycle";
import type { PcSlip, PcSlipLine } from "../petty-cash-slips";

const line = (status: PcSlipLine["status"], amount: number, over = {}) =>
  ({ status, amount, description: "Courier", voucher_no: null, review_note: null, ...over }) as PcSlipLine;
const slip = (over: Partial<PcSlip> = {}) => ({
  kind: "cash", status: "with_person", amount: 500, person_id: "u1", person_name: "Ravi Kumar", due_date: "2026-12-27",
  given_at: "2026-12-20T05:00:00Z", confirmed_at: null, over_budget_by: null, paid_back_at: null,
  payback_approval: "none", lines: [], ...over,
}) as PcSlip;
const today = "2026-12-22";
const confirmed = { confirmed_at: "2026-12-20T06:00:00Z" };
const current = (l: ReturnType<typeof slipLifecycle>) => l!.steps.find((s) => s.state === "current")?.label;

describe("slipLifecycle for the person", () => {
  const me = (over: Partial<PcSlip> = {}) => slipLifecycle(slip(over), false, today)!;

  it("starts at confirming, then adding, submitting and waiting", () => {
    expect(me()).toMatchObject({ turn: "you", confirmNow: true });
    expect(current(me())).toBe("You confirm");
    expect(current(me(confirmed))).toBe("Add spends");
    expect(current(me({ ...confirmed, lines: [line("draft", 410)] }))).toBe("Submit");
    const waiting = me({ ...confirmed, status: "sent", lines: [line("sent", 500)] });
    expect(current(waiting)).toBe("Accounts checks");
    expect(waiting.turn).toBe("wait");
  });

  it("goes back to Submit when a line is sent back, with the reason", () => {
    const l = me({ ...confirmed, lines: [line("sent_back", 260, { review_note: "Photo not readable" })] });
    expect(l.turn).toBe("back");
    expect(l.next).toContain("Photo not readable");
    expect(current(l)).toBe("Submit");
  });

  it("asks for the rest when only part was submitted", () => {
    const l = me({ ...confirmed, status: "sent", lines: [line("sent", 300)] });
    expect(current(l)).toBe("Add spends");
    expect(l.next).toContain("₹200");
  });

  it("does not tick a receipt nobody confirmed", () => {
    const l = me({ status: "sent", lines: [line("sent", 500)] });
    expect(l.steps.find((s) => s.label === "You confirm")?.state).toBe("missed");
  });

  it("ends at Closed, or at Paid back when more was spent", () => {
    const done = me({ ...confirmed, status: "cleared", lines: [line("accepted", 500)] });
    expect(done.turn).toBe("done");
    expect(done.steps.every((s) => s.state === "done")).toBe(true);
    const over = me({ ...confirmed, status: "to_repay", lines: [line("accepted", 640)] });
    expect(current(over)).toBe("Paid back to you");
    expect(over.next).toContain("₹140");
  });

  it("puts admin approval first when past the limit", () => {
    const l = me({ status: "waiting_admin", given_at: null, over_budget_by: 100 });
    expect(current(l)).toBe("Admin approves");
  });

  it("has no receipt steps on a claim", () => {
    const l = me({ kind: "claim", amount: 0, given_at: null, lines: [line("draft", 220)] });
    expect(l.steps.map((s) => s.label)).toEqual(["Add what you paid", "Submit", "Accounts checks", "Paid back to you"]);
    expect(current(l)).toBe("Submit");
  });
});

describe("slipLifecycle for Accounts", () => {
  const desk = (over: Partial<PcSlip> = {}) => slipLifecycle(slip(over), true, today)!;

  it("says whose turn it is", () => {
    expect(desk().turn).toBe("wait");
    expect(desk({ ...confirmed, status: "sent", lines: [line("sent", 500)] }).turn).toBe("you");
  });

  it("stays open until the accepted lines are in Tally", () => {
    const toPost = desk({ ...confirmed, status: "cleared", lines: [line("accepted", 500)] });
    expect(current(toPost)).toBe("Posted in Tally");
    expect(desk({ ...confirmed, status: "cleared", lines: [line("accepted", 500, { voucher_no: "PV-1" })] }).turn).toBe("done");
  });
});

describe("slips with no steps", () => {
  it("returns nothing for cancelled, rejected and box spends", () => {
    for (const over of [{ status: "cancelled" }, { status: "rejected" }, { kind: "box" }] as Partial<PcSlip>[]) {
      expect(slipLifecycle(slip(over), false, today)).toBeNull();
    }
  });
});
