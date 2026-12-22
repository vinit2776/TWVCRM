import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingFunctionError, resolveDepositContractForStatement } from "@/lib/deposit-adjustment-contract";

function clientReturning(result: { data: unknown; error: { code?: string; message: string } | null }) {
  return { rpc: vi.fn().mockResolvedValue(result) } as unknown as SupabaseClient;
}

describe("isMissingFunctionError", () => {
  it("recognises PostgREST and Postgres missing-function codes", () => {
    expect(isMissingFunctionError({ code: "PGRST202" })).toBe(true);
    expect(isMissingFunctionError({ code: "42883" })).toBe(true);
    expect(isMissingFunctionError({ code: "42501" })).toBe(false);
    expect(isMissingFunctionError(null)).toBe(false);
  });
});

describe("resolveDepositContractForStatement", () => {
  it("uses the customer's contract for an ad-hoc invoice with none of its own", async () => {
    const admin = clientReturning({ data: "contract-of-customer", error: null });
    await expect(resolveDepositContractForStatement(admin, { id: "s1", contract_id: null })).resolves.toBe("contract-of-customer");
  });

  it("returns null when the customer has no contract", async () => {
    const admin = clientReturning({ data: null, error: null });
    await expect(resolveDepositContractForStatement(admin, { id: "s1", contract_id: null })).resolves.toBeNull();
  });

  it("falls back to the statement's own contract before the migration is applied", async () => {
    const admin = clientReturning({ data: null, error: { code: "PGRST202", message: "not found" } });
    await expect(resolveDepositContractForStatement(admin, { id: "s1", contract_id: "c1" })).resolves.toBe("c1");
  });
});
