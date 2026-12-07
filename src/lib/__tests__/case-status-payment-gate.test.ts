import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { caseAwaitingPayment } from "@/lib/vo-execution-gate";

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
