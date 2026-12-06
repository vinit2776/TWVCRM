import { describe, expect, it } from "vitest";
import { allocateOldestFirst, balancePaise, sortOldestFirst, validateAllocations, type OpenStatement } from "../vo-receipt-allocation";

const st = (id: string, due: string | null, total: number, paid = 0, no = id): OpenStatement => ({
  id, statement_number: no, due_date: due, total_amount: total, paid_to_date: paid,
});

describe("sortOldestFirst", () => {
  it("orders by due date, none last, ties by number", () => {
    const list = [st("c", null, 1), st("b", "2026-02-01", 1, 0, "B2"), st("a", "2026-02-01", 1, 0, "B1"), st("d", "2026-01-01", 1)];
    expect(sortOldestFirst(list).map((s) => s.id)).toEqual(["d", "a", "b", "c"]);
  });
});

describe("balancePaise", () => {
  it("uses the whole-rupee total and credits cash plus TDS", () => {
    expect(balancePaise(st("a", null, 11800.4, 1000))).toBe(1080000);
    expect(balancePaise(st("a", null, 100, 500))).toBe(0);
  });
});

describe("allocateOldestFirst", () => {
  const open = [st("b", "2026-02-01", 5000), st("a", "2026-01-01", 3000), st("c", "2026-03-01", 4000)];
  it("fills the oldest first and leaves the last one part paid", () => {
    const r = allocateOldestFirst(open, 9000);
    expect(r.allocations.map((a) => [a.statement_id, a.amount])).toEqual([["a", 3000], ["b", 5000], ["c", 1000]]);
    expect(r.unallocated).toBe(0);
  });
  it("TDS lets an invoice close with less cash", () => {
    const r = allocateOldestFirst(open, 2700, { a: { amount: 300, section: "194C" } });
    expect(r.allocations).toEqual([{ statement_id: "a", amount: 2700, tds_amount: 300, tds_section: "194C" }]);
  });
  it("reports an overpayment as unallocated", () => {
    expect(allocateOldestFirst(open, 13000).unallocated).toBe(1000);
  });
  it("works in paise without float drift", () => {
    const r = allocateOldestFirst([st("a", null, 100), st("b", null, 100)], 150.1);
    expect(r.allocations.map((a) => a.amount)).toEqual([100, 50.1]);
  });
  it("skips settled invoices", () => {
    expect(allocateOldestFirst([st("a", "2026-01-01", 1000, 1000), st("b", "2026-02-01", 1000)], 500).allocations[0].statement_id).toBe("b");
  });
});

describe("validateAllocations", () => {
  const open = [st("a", "2026-01-01", 3000), st("b", "2026-02-01", 5000)];
  const a = (id: string, amount: number, tds = 0) => ({ statement_id: id, amount, tds_amount: tds });
  it("accepts an exact allocation", () => expect(validateAllocations(open, [a("a", 3000), a("b", 1000)], 4000)).toEqual([]));
  it("sum must equal the amount received", () => expect(validateAllocations(open, [a("a", 3000)], 4000)).toHaveLength(1));
  it("refuses more than the balance, allowing one rupee of slack", () => {
    expect(validateAllocations(open, [a("a", 3001)], 3001)).toEqual([]);
    expect(validateAllocations(open, [a("a", 3002)], 3002)).toHaveLength(1);
  });
  it("TDS needs cash and counts toward the balance", () => {
    expect(validateAllocations(open, [a("a", 0, 300)], 0).length).toBeGreaterThan(0);
    expect(validateAllocations(open, [a("a", 2700, 300)], 2700)).toEqual([]);
    expect(validateAllocations(open, [a("a", 2900, 300)], 2900)).toHaveLength(1);
  });
  it("refuses unknown and repeated invoices", () => {
    expect(validateAllocations(open, [a("x", 100)], 100).join(" ")).toMatch(/not open/);
    expect(validateAllocations(open, [a("a", 100), a("a", 100)], 200)).toHaveLength(1);
  });
});
