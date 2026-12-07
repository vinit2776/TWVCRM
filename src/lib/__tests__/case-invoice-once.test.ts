import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { casesOnCombinedInvoices } from "@/lib/case-combined-billing";
import { computeCaseInvoice } from "@/lib/case-invoicing";
import { dueDateAfter } from "@/lib/case-due-days";

const db = (links: unknown, invoices: unknown, error: { message: string } | null = null) => ({
  from: (table: string) => {
    const result = { data: error ? null : table === "billing_statement_cases" ? links : invoices, error };
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "is", "neq"]) q[m] = () => q;
    q.then = (resolve: (v: unknown) => unknown) => resolve(result);
    return q;
  },
}) as unknown as SupabaseClient;

describe("casesOnCombinedInvoices", () => {
  it("collects cases from combined statements and from older invoices without one", async () => {
    const set = await casesOnCombinedInvoices(db([{ case_id: "a" }], [{ items: [{ case_id: "b" }, {}] }]), "agg");
    expect([...set].sort()).toEqual(["a", "b"]);
  });
  it("fails rather than report a case as unbilled when the check can't be made", async () => {
    await expect(casesOnCombinedInvoices(db([], [], { message: "down" }), "agg")).rejects.toThrow("Could not check");
  });
});

describe("a postpaid partner case's own invoice", () => {
  const kase = {
    id: "c", rate: 12000, start_date: "2027-01-01", tenure_months: 12, case_source: "aggregator" as const,
    bill_to: null, aggregator_id: "agg", client_gst_number: null, client_name: "Asha", client_company_name: null,
    aggregator: { name: "Partner", gst_number: "G", same_state_as_twv: true, billing_mode: "gst_direct" as const, billing_method: "postpaid" },
  };
  it("is billed to the partner for the whole term fee, with no per-case choice needed", () => {
    const r = computeCaseInvoice(kase);
    expect(r).toMatchObject({ billTo: "aggregator", buyerName: "Partner", subtotal: 12000, total: 14160 });
  });
  it("still needs the choice on a prepaid case that has none", () => {
    expect(() => computeCaseInvoice({ ...kase, aggregator: { ...kase.aggregator, billing_method: "prepaid" } })).toThrow("Bill-to");
  });
});

describe("dueDateAfter", () => {
  it("counts days from now", () => {
    expect(dueDateAfter(15, new Date("2027-01-01T10:00:00Z"))).toBe("2027-01-16");
    expect(dueDateAfter(0, new Date("2027-01-01T10:00:00Z"))).toBe("2027-01-01");
  });
});

// The route builds the aggregator object by hand; losing a field there once
// made every older postpaid case ask who to bill.
describe("the invoice route", () => {
  it("passes the partner's payment method in both places it builds the case", () => {
    const src = readFileSync(join(process.cwd(), "src/app/api/cases/[id]/invoice/route.ts"), "utf8");
    expect(src.match(/billing_method: aggregator\.billing_method/g)).toHaveLength(2);
  });
});

// Recipients are chosen from the case's bill_to, so a blank one would send the
// partner's invoice to the end client.
describe("billing a case that recorded no one", () => {
  it("records who is billed before creating the invoice", () => {
    const src = readFileSync(join(process.cwd(), "src/lib/case-invoicing.ts"), "utf8");
    const record = src.indexOf(".update({ bill_to: computed.billTo })");
    expect(record).toBeGreaterThan(-1);
    expect(record).toBeLessThan(src.indexOf('statement_type: "vo_case",\n      created_via'));
  });
});
