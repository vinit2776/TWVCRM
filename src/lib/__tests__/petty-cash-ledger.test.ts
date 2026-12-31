import { describe, expect, it } from "vitest";
import { deskLine, buildLedger, ledgerMonth, ledgerPeople, ledgerTotals, slipForNewLine, unexplained } from "@/lib/petty-cash-ledger";
import { needsSpendApproval, type PcSlip, type PcSlipLine, type PcLineStatus } from "@/lib/petty-cash-slips";

const line = (amount: number, status: PcLineStatus, created_at = "2026-12-02T05:00:00Z", id = `${amount}-${status}`) =>
  ({ id, amount, status, created_at, description: "x", kind: "bill" }) as PcSlipLine;

const slip = (over: Partial<PcSlip>): PcSlip => ({
  id: "s1", kind: "cash", status: "with_person", amount: 1000, purpose: "supplies", person_id: "u1", person_name: "A",
  given_at: "2026-12-01T05:00:00Z", paid_back_at: null, payback_amount: null, lines: [], ...over,
}) as PcSlip;

describe("buildLedger", () => {
  it("debits money given, credits spends and keeps a running balance", () => {
    const rows = buildLedger([slip({ lines: [line(300, "accepted"), line(200, "draft", "2026-12-03T05:00:00Z")] })]);
    expect(rows.map((r) => r.balance)).toEqual([1000, 700, 500]);
  });
  it("shows a rejected line without moving the balance", () => {
    const rows = buildLedger([slip({ lines: [line(300, "sent_back")] })]);
    expect(rows[1].counted).toBe(false);
    expect(rows[1].balance).toBe(1000);
    expect(ledgerTotals(rows)).toEqual({ debit: 1000, credit: 0, balance: 1000 });
  });
  it("goes negative on own money, and a pay-back brings it to zero", () => {
    const claim = slip({ kind: "claim", amount: 0, given_at: null, lines: [line(450, "accepted")] });
    expect(ledgerTotals(buildLedger([claim])).balance).toBe(-450);
    const paid = { ...claim, paid_back_at: "2026-12-05T05:00:00Z", payback_amount: 450 };
    expect(ledgerTotals(buildLedger([paid])).balance).toBe(0);
  });
  it("leaves out cancelled slips, box spends and money not yet handed over", () => {
    expect(buildLedger([slip({ status: "cancelled" }), slip({ kind: "box" }), slip({ status: "ready" })])).toEqual([]);
  });
});

describe("ledgerMonth", () => {
  it("carries the earlier balance into the month, by the India date", () => {
    const rows = buildLedger([slip({ lines: [line(100, "accepted", "2026-12-31T20:00:00Z")] })]);
    const january = ledgerMonth(rows, "2027-01");
    expect(january.opening).toBe(1000);
    expect(january.rows).toHaveLength(1);
  });
});

describe("ledgerPeople", () => {
  it("totals each person and counts what Accounts has to check", () => {
    expect(ledgerPeople([slip({ lines: [line(400, "sent")] })])).toEqual([
      { key: "u1", name: "A", debit: 1000, credit: 400, balance: 600, toCheck: 1 },
    ]);
  });
});

describe("slipForNewLine", () => {
  it("uses the oldest money still unexplained", () => {
    const old = slip({ id: "old", given_at: "2026-11-01T05:00:00Z", lines: [line(400, "sent_back")] });
    expect(unexplained(old)).toBe(1000);
    expect(slipForNewLine([slip({ id: "new" }), old])?.id).toBe("old");
  });
  it("falls back to an open claim, but never for a return", () => {
    const claim = slip({ id: "c", kind: "claim", amount: 0, given_at: null });
    expect(slipForNewLine([claim])?.id).toBe("c");
    expect(slipForNewLine([claim], true)).toBeNull();
  });
});

describe("needsSpendApproval", () => {
  const spend = { kind: "bill", amount: 5001 };
  it("asks for one spend above the amount only", () => {
    expect(needsSpendApproval(spend, "cash", 5000)).toBe(true);
    expect(needsSpendApproval({ ...spend, amount: 5000 }, "cash", 5000)).toBe(false);
    expect(needsSpendApproval(spend, "claim", 5000)).toBe(true);
  });
  it("leaves out returns, ticket spends, box spends and ones already approved", () => {
    expect(needsSpendApproval({ ...spend, kind: "return" }, "cash", 5000)).toBe(false);
    expect(needsSpendApproval({ ...spend, task_spend_pr_id: "pr" }, "cash", 5000)).toBe(false);
    expect(needsSpendApproval({ ...spend, approved_at: "2026-12-31" }, "cash", 5000)).toBe(false);
    expect(needsSpendApproval(spend, "box", 5000)).toBe(false);
  });
});

describe("deskLine", () => {
  const lines = [
    { status: "sent", amount: 100 }, { status: "sent", amount: 6000, needs_approval: true }, { status: "accepted", amount: 50 },
  ];
  const slips = [{ lines }] as unknown as Parameters<typeof deskLine>[1];
  const booking = [{ amount: 590, handover_requested_at: null }, { amount: 10, handover_requested_at: "2026-12-31" }];

  it("adds booking cash to what they hold and splits what is waiting", () => {
    expect(deskLine(1200, slips, booking)).toMatchObject({
      onHand: 1800, petty: 1200, bookingCash: 600, owed: 0, toApprove: 1, toApproveAmount: 100, toReceive: 1, withAdmin: 1,
    });
  });
  it("shows money we owe apart from cash held", () => {
    expect(deskLine(-750, [], booking)).toMatchObject({ onHand: 600, petty: 0, owed: 750 });
  });
});
