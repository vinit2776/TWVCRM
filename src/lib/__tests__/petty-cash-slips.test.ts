import { describe, it, expect } from "vitest";
import { slipFigures, canEditLines, canDecideSlip, returnLimit, todayIST, addDays, type PcSlipLine } from "../petty-cash-slips";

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
  const s = { status: "waiting_admin" as const, created_by: "acc", person_id: "u1" };
  it("is admin only", () => {
    expect(canDecideSlip("admin", "a", s).ok).toBe(true);
    expect(canDecideSlip("accounts", "acc2", s).ok).toBe(false);
  });
  it("refuses your own request or your own money", () => {
    expect(canDecideSlip("admin", "acc", s).ok).toBe(false);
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
