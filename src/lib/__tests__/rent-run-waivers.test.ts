import { describe, it, expect, vi } from "vitest";

const admin = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: () => admin.client, createClient: async () => admin.client }));
vi.mock("@/lib/send-proforma", () => ({ dispatchProforma: vi.fn(), dispatchGstDirect: vi.fn() }));
vi.mock("@/lib/tally-handoff-server", () => ({ handleStatementFinalized: vi.fn() }));

import { generateRentProformas } from "../billing";

/** Every filter returns the same builder; awaiting it yields the table's rows. */
function fakeSupabase(tables: Record<string, unknown[]>) {
  return {
    from(table: string) {
      const result = { data: tables[table] ?? [], error: null };
      const builder: Record<string | symbol, unknown> = new Proxy({}, {
        get(_target, prop) {
          if (prop === "then") return (resolve: (v: unknown) => void) => resolve(result);
          if (prop === "maybeSingle" || prop === "single") return async () => ({ data: { id: "period" }, error: null });
          return () => builder;
        },
      });
      return builder;
    },
  } as unknown as Parameters<typeof generateRentProformas>[0];
}

const CONTRACT = {
  id: "c1", contract_number: "TWV-C-TEST", title: "Test", status: "active",
  total_amount: 10000, subtotal: 10000, tax_percentage: 18, billing_cycle: "monthly",
  start_date: "2026-06-01", end_date: "2027-05-31", next_billing_date: null, seats: 1,
  phase_start_date: null, location_id: "l1", lead_id: "x", billing_mode: "proforma_first",
  po_number: null, items: null, lead: null,
};

const run = (waivers: unknown[]) => {
  const client = fakeSupabase({ contracts: [CONTRACT], contract_rent_waivers: waivers });
  admin.client = client;
  return generateRentProformas(client, { month: 12, year: 2026, dryRun: true });
};

describe("rent run and waived months", () => {
  it("bills January when nothing is waived", async () => {
    const result = await run([]);
    expect(result.preview.map((p) => p.contract_number)).toEqual(["TWV-C-TEST"]);
    expect(result.waived).toEqual([]);
  });

  it("does not bill a waived month", async () => {
    const result = await run([{ contract_id: "c1", waived_month: "2027-01-01" }]);
    expect(result.preview).toEqual([]);
    expect(result.waived).toEqual(["TWV-C-TEST"]);
  });
});
