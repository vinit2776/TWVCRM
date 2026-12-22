import { describe, expect, it, vi } from "vitest";
import { loadWaitingForMe } from "@/lib/waiting-for-me";

vi.mock("@/lib/procurement/approval-threshold", () => ({ getApprovalThreshold: async () => 0 }));
vi.mock("@/lib/task-spend-server", () => ({ loadSpendPeople: async () => [], loadSpendRows: async () => [] }));

const addendum = (id: string, createdBy: string) => ({
  id, case_id: "case-1", addendum_number: 1, params: { kind: "same_entity", newName: "Zeta Co" }, reason: "Renamed", fee_amount: 1000,
  created_by: createdBy, created_at: "2026-12-20T10:00:00Z", updated_at: "2026-12-20T10:00:00Z",
  cases: { case_number: "TWV-CASE-0030", client_name: "Old Co", client_company_name: "Old Co" }, creator: { full_name: "Asha" },
});

/** A client where only case_addenda has rows; every table asked is recorded. */
function fakeAdmin(rows: unknown[]) {
  const asked: string[] = [];
  const chain = (data: unknown[]): unknown => new Proxy({}, {
    get: (_t, prop) => prop === "then" ? (res: (v: unknown) => unknown) => res({ data, error: null }) : () => chain(data),
  });
  return { asked, client: { from: (t: string) => { asked.push(t); return chain(t === "case_addenda" ? rows : []); } } as never };
}

describe("loadWaitingForMe for a sales rep", () => {
  it("returns only VO addenda, and reads no other approval table", async () => {
    const { client, asked } = fakeAdmin([addendum("a1", "someone-else")]);
    const out = await loadWaitingForMe(client, { id: "rep-1", role: "sales_rep" });
    expect(out.items.map((i) => i.kind)).toEqual(["case_addendum"]);
    expect(out.items[0].title).toBe("VO name change · TWV-CASE-0030");
    // approval_pins holds pins, not requests: every list reads it to mark pinned items.
    expect(asked.filter((t) => t !== "case_addenda" && t !== "app_settings" && t !== "approval_pins")).toEqual([]);
  });
  it("includes their own draft, since a sales rep may approve it for now", async () => {
    const { client } = fakeAdmin([addendum("a2", "rep-1")]);
    const out = await loadWaitingForMe(client, { id: "rep-1", role: "sales_rep" });
    expect(out.items).toHaveLength(1);
  });
  it("a manager does not get their own draft", async () => {
    const { client } = fakeAdmin([addendum("a3", "mgr-1")]);
    const out = await loadWaitingForMe(client, { id: "mgr-1", role: "manager" });
    expect(out.items.filter((i) => i.kind === "case_addendum")).toHaveLength(0);
  });
  it("other roles still get nothing", async () => {
    const { client } = fakeAdmin([addendum("a4", "x")]);
    expect((await loadWaitingForMe(client, { id: "u", role: "accounts" })).items).toEqual([]);
  });
});
