import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { invoicesOfParty } from "@/lib/vo-receipt-server";
import { allocateOldestFirst, validateAllocations } from "@/lib/vo-receipt-allocation";
import type { VoReceivableRow } from "@/lib/vo-receivables-server";

const row = (id: string, partyKey: string, over: Partial<VoReceivableRow> = {}) => ({
  id, statement_number: `BS-${id}`, due_date: "2027-01-10", total_amount: 1180, balance_due: 1180, case_id: `case-${id}`,
  case_number: `C-${id}`, client_name: "x", party: { key: partyKey }, ...over,
}) as unknown as VoReceivableRow;

const rows = [row("1", "agg:a"), row("2", "agg:a", { balance_due: 500, due_date: "2027-01-01" }), row("3", "agg:b")];

describe("invoicesOfParty", () => {
  it("takes only that party's invoices, with what has already been paid", () => {
    const open = invoicesOfParty(rows, { aggregator_id: "a" });
    expect(open.map((o) => [o.id, o.paid_to_date])).toEqual([["1", 0], ["2", 680]]);
    expect(invoicesOfParty(rows, { case_id: "case-3" }).map((o) => o.id)).toEqual(["3"]);
  });
  it("lets one receipt fill the oldest first and passes its own check", () => {
    const open = invoicesOfParty(rows, { aggregator_id: "a" });
    const { allocations, unallocated } = allocateOldestFirst(open, 1000);
    expect(allocations.map((a) => [a.statement_id, a.amount])).toEqual([["2", 500], ["1", 500]]);
    expect(unallocated).toBe(0);
    expect(validateAllocations(open, allocations, 1000)).toEqual([]);
  });
});

describe("receipt route", () => {
  const src = readFileSync(join(process.cwd(), "src/app/api/billing-receipts/route.ts"), "utf8");
  it("answers a repeat before re-checking balances the first attempt reduced", () => {
    expect(src.indexOf('.eq("idempotency_key"')).toBeLessThan(src.indexOf("validateAllocations(open"));
  });
  it("is limited to the payment roles and never queues the shelved Tally bridge", () => {
    expect(src).toContain("canRecordPayments(dbUser.role)");
    expect(src).not.toContain("tally/enqueue");
  });
});
