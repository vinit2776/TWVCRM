import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { caseAwaitingPayment } from "@/lib/vo-execution-gate";
import { CASE_STATUS_TRANSITIONS } from "@/lib/constants";
import { transitionCaseStatusSchema } from "@/lib/validations";

function client(caseRow: Record<string, unknown>, statement: Record<string, unknown> | null) {
  return {
    from: (table: string) => {
      const q = {
        select: () => q, eq: () => q, is: () => q, order: () => q, limit: () => q,
        single: async () => ({ data: caseRow }),
        maybeSingle: async () => ({ data: table === "billing_statements" ? statement : caseRow }),
      };
      return q;
    },
  } as unknown as SupabaseClient;
}

describe("marking a case paid or active", () => {
  it("is held for an unpaid direct case", async () => {
    expect(await caseAwaitingPayment(client({ aggregator_id: null }, { payment_status: "unpaid" }), "c")).toBe(true);
  });
  it("is allowed once paid", async () => {
    expect(await caseAwaitingPayment(client({ aggregator_id: null }, { payment_status: "paid" }), "c")).toBe(false);
  });
  it("is not held for a postpaid aggregator", async () => {
    const row = { aggregator_id: "a", aggregator: { billing_method: "postpaid" } };
    expect(await caseAwaitingPayment(client(row, null), "c")).toBe(false);
  });
});

describe("status change request", () => {
  // A status the dialog offers but the request rejects can never be chosen.
  it("accepts every status a case can be moved to", () => {
    const offered = [...new Set(Object.values(CASE_STATUS_TRANSITIONS).flat())];
    expect(offered.filter((status) => !transitionCaseStatusSchema.safeParse({ status }).success)).toEqual([]);
  });
});
