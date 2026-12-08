import { describe, expect, it } from "vitest";
import { parseReceiptForm } from "@/lib/receipt-input";
import { proposalReceipts, proposalReceiptEvent } from "@/lib/lead-timeline";
import { depositPosition } from "@/lib/deposit-instalments";

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  return f;
};
const NOW = new Date("2026-12-08T06:00:00Z");
const NOTE = "bank transfer received";

describe("parseReceiptForm", () => {
  it("accepts any positive amount, however small against what is due", () => {
    const r = parseReceiptForm(form({ amount: "10000", notes: NOTE }), NOW);
    expect(r).toMatchObject({ amount: 10000, receivedDate: "2026-12-08", receivedAt: NOW.toISOString() });
  });

  it("keeps a past receipt on its own day", () => {
    const r = parseReceiptForm(form({ amount: "1", notes: NOTE, payment_date: "2026-11-30" }), NOW);
    expect(r).toMatchObject({ receivedDate: "2026-11-30", receivedAt: "2026-11-30T06:30:00.000Z" });
  });

  it("refuses zero, a missing note and a future date", () => {
    expect(parseReceiptForm(form({ amount: "0", notes: NOTE }), NOW)).toHaveProperty("error");
    expect(parseReceiptForm(form({ amount: "5", notes: "short" }), NOW)).toHaveProperty("error");
    expect(parseReceiptForm(form({ amount: "5", notes: NOTE, payment_date: "2999-01-01" }), NOW)).toHaveProperty("error");
  });
});

describe("a short receipt leaves the balance due", () => {
  it("95,000 of 1,05,000 keeps 10,000 to collect", () => {
    const pos = depositPosition(105000, [{ amount: 95000, status: "paid", paid_amount: 95000 }]);
    expect(pos.balance).toBe(10000);
  });

  it("an ask paid short counts only what arrived", () => {
    const pos = depositPosition(105000, [{ amount: 40000, status: "paid", paid_amount: 10000 }]);
    expect(pos).toMatchObject({ paid: 10000, awaiting: 0, notYetAsked: 95000, balance: 95000 });
  });
});

describe("proposalReceipts", () => {
  const proposal = {
    id: "p1",
    proposal_number: "PROP-1",
    deposit_payment_status: "paid",
    deposit_payment_amount: 105000,
    deposit_payment_received_at: "2026-12-08T06:15:00Z",
    deposit_recorder: { full_name: "Admin" },
  };
  const part = (id: string, amount: number) => ({ id, proposal_id: "p1", paid_amount: amount, paid_at: "2026-12-08T06:00:00Z" });

  it("lists a single full deposit payment", () => {
    const rows = proposalReceipts([proposal], [], []);
    expect(rows).toHaveLength(1);
    expect(proposalReceiptEvent(rows[0], (n) => `Rs ${n}`)).toMatchObject({ group: "money", title: "Security deposit Rs 105000 received", actor: "Admin" });
  });

  it("lists each part once, not the rolled-up total as well", () => {
    expect(proposalReceipts([proposal], [part("a", 10000), part("b", 95000)], []).map((r) => r.amount)).toEqual([10000, 95000]);
  });

  it("leaves out a first payment already listed under its proforma statement", () => {
    const rows = proposalReceipts(
      [{ id: "p2", proposal_number: "PROP-2", payment_status: "paid", payment_amount: 41300, payment_received_at: "2026-12-07T00:00:00Z", payment_reference: "statement:abc" }],
      [], [],
    );
    expect(rows).toEqual([]);
  });
});
