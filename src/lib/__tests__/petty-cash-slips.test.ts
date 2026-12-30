import { describe, it, expect } from "vitest";
import { amountOwed, canReview, slipFigures, canEditLines, canDecideSlip, returnLimit, todayIST, addDays, type PcSlipLine, notAcknowledged, needsReceiptConfirm } from "../petty-cash-slips";

const line = (amount: number, status: PcSlipLine["status"]) => ({ amount, status }) as PcSlipLine;
const slip = (lines: PcSlipLine[], over = {}) => ({ amount: 3000, status: "sent" as const, due_date: "2026-12-25", lines, ...over });

describe("slipFigures", () => {
  it("separates what the person owes from what Accounts has to check", () => {
    const f = slipFigures(slip([line(1840, "sent"), line(600, "sent"), line(150, "sent")]), "2026-12-29");
    expect(f).toMatchObject({ sent: 2590, toSend: 410, accepted: 0, overdue: true });
  });
  it("is not overdue once everything has been sent", () => {
    expect(slipFigures(slip([line(3000, "sent")]), "2026-12-29")).toMatchObject({ toSend: 0, overdue: false });
  });
  it("still counts lines added but not sent as the person's to send", () => {
    expect(slipFigures(slip([line(400, "draft")], { status: "with_person" }), "2026-12-20")).toMatchObject({ draft: 400, toSend: 3000, overdue: false });
  });
  it("is not overdue on the due date itself", () => {
    expect(slipFigures(slip([]), "2026-12-25").overdue).toBe(false);
  });
  it("nothing to send on a slip not yet handed over", () => {
    expect(slipFigures(slip([], { status: "waiting_admin" }), "2026-12-29").toSend).toBe(0);
  });
});

describe("canEditLines", () => {
  const s = { person_id: "u1", status: "with_person" as const };
  it("allows the person and accounts, not others", () => {
    expect(canEditLines("sales_rep", "u1", s).ok).toBe(true);
    expect(canEditLines("accounts", "x", s).ok).toBe(true);
    expect(canEditLines("manager", "m", s).ok).toBe(false);
  });
  it("closes a slip that is not open", () => {
    expect(canEditLines("admin", "a", { person_id: "u1", status: "cleared" }).ok).toBe(false);
  });
});

describe("canDecideSlip", () => {
  const s = { status: "waiting_admin" as const, person_id: "u1" };
  it("is admin only, including the admin who raised it", () => {
    expect(canDecideSlip("admin", "a", s).ok).toBe(true);
    expect(canDecideSlip("accounts", "acc2", s).ok).toBe(false);
  });
  it("refuses money that is for yourself", () => {
    expect(canDecideSlip("admin", "u1", s).ok).toBe(false);
  });
});

describe("returnLimit", () => {
  it("ignores sent-back lines", () => {
    expect(returnLimit(500, [line(360, "draft"), line(40, "sent"), line(100, "sent_back")])).toBe(100);
  });
});

describe("dates", () => {
  it("uses the India date", () => {
    expect(todayIST(new Date("2026-12-31T20:00:00Z"))).toBe("2027-01-01");
    expect(addDays("2026-12-29", 7)).toBe("2027-01-05");
  });
});

describe("amountOwed", () => {
  const lines = [line(1130, "accepted"), line(50, "sent_back")];
  it("is the accepted spend above what was given", () => {
    expect(amountOwed({ amount: 1000, status: "to_repay", lines })).toBe(130);
  });
  it("is the whole accepted amount on a claim", () => {
    expect(amountOwed({ amount: 0, status: "to_repay", lines: [line(650, "accepted")] })).toBe(650);
  });
  it("is nothing until the slip is waiting to be paid back", () => {
    expect(amountOwed({ amount: 1000, status: "sent", lines })).toBe(0);
  });
});

describe("canReview", () => {
  it("lets accounts and admin check others, never themselves", () => {
    expect(canReview("accounts", "a", { person_id: "u1" }).ok).toBe(true);
    expect(canReview("admin", "u1", { person_id: "u1" }).ok).toBe(false);
    expect(canReview("manager", "m", { person_id: "u1" }).ok).toBe(false);
  });
});

describe("notAcknowledged", () => {
  const given = { status: "with_person", kind: "cash", person_id: "u1", given_at: "2026-12-30T10:00:00Z", confirmed_at: null } as const;
  it("flags money handed over and not confirmed", () => expect(notAcknowledged(given)).toBe(true));
  it("clears once confirmed or closed", () => {
    expect(notAcknowledged({ ...given, confirmed_at: "2026-12-30T11:00:00Z" })).toBe(false);
    expect(notAcknowledged({ ...given, status: "cleared" })).toBe(false);
  });
  it("skips claims and people with no login", () => {
    expect(notAcknowledged({ ...given, kind: "claim" })).toBe(false);
    expect(notAcknowledged({ ...given, person_id: null })).toBe(false);
  });
});


describe("needsReceiptConfirm", () => {
  const given = { kind: "cash", person_id: "u1", given_at: "2026-12-30T10:00:00Z", confirmed_at: null } as const;
  it("asks the holder once", () => {
    expect(needsReceiptConfirm(given, "u1")).toBe(true);
    expect(needsReceiptConfirm({ ...given, confirmed_at: "2026-12-30T11:00:00Z" }, "u1")).toBe(false);
  });
  it("does not ask someone submitting for them, a claim, or money not yet handed over", () => {
    expect(needsReceiptConfirm(given, "accounts")).toBe(false);
    expect(needsReceiptConfirm({ ...given, kind: "claim" }, "u1")).toBe(false);
    expect(needsReceiptConfirm({ ...given, given_at: null }, "u1")).toBe(false);
  });
});
