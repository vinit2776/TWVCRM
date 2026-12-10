/**
 * Blocking a contract member must reach every door they still have, using the
 * access row id the block route looks up (not the device id).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const MEMBER = "11111111-1111-4111-8111-111111111111";
const row = (n: number, label: string, status: string) => ({
  id: `aaaaaaaa-aaaa-4aaa-8aaa-00000000000${n}`,
  entity_id: MEMBER,
  user_type: "member",
  device_id: `dddddddd-dddd-4ddd-8ddd-00000000000${n}`,
  cosec_user_id: `M${n}`,
  enrollment_status: status,
  device: { label, device_ip: `10.0.0.${n}`, device_port: 80, device_password: "test" },
});

const state = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  offline: [] as string[],
  offlineError: "",
  calls: [] as string[],
}));

vi.mock("@/lib/supabase/server", () => {
  const table = (name: string) => {
    const filters: [string, unknown][] = [];
    let columns = "";
    let patch: Record<string, unknown> | null = null;
    const matches = () => {
      const all = name === "contract_members" ? [{ id: MEMBER, is_active: true }] : state.rows;
      return all.filter(r => filters.every(([c, v]) => c === "contract_id" || (r as Record<string, unknown>)[c] === v));
    };
    // Like PostgREST, return only the selected columns.
    const pick = (r: Record<string, unknown>) =>
      columns === "*"
        ? r
        : Object.fromEntries(columns.replace(/\([^)]*\)/g, "").split(",").map(c => c.trim().split(":")[0]).map(c => [c, r[c]]));
    const q = {
      select: (c: string) => ((columns = c), q),
      update: (p: Record<string, unknown>) => ((patch = p), q),
      eq: (c: string, v: unknown) => (filters.push([c, v]), q),
      in: () => q,
      order: () => q,
      single: async () => {
        const found = matches()[0];
        return { data: found ? pick(found) : null, error: null };
      },
      then: (resolve: (v: unknown) => unknown) => {
        if (patch) matches().forEach(r => Object.assign(r, patch));
        return resolve({ data: matches().map(pick), error: null });
      },
    };
    return q;
  };
  const client = { auth: { getUser: async () => ({ data: { user: { id: "auth-1" } } }) }, from: table };
  return { createClient: async () => client, createAdminClient: () => client };
});
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/cosec", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/cosec")>()),
  setUserActive: vi.fn(async (_device: unknown, cosecUserId: string) => {
    if (state.offline.includes(cosecUserId)) throw new Error(state.offlineError);
    state.calls.push(cosecUserId);
  }),
}));

import { GET } from "@/app/api/contracts/[id]/members/route";
import { POST } from "@/app/api/cosec/block-user/route";
import { blockMemberDoors } from "@/lib/member-door-block";

const callRoute = ((url: string, init: RequestInit) =>
  POST(new Request(`http://localhost${url}`, init) as unknown as NextRequest)) as unknown as typeof fetch;

const loadAccess = async () => {
  const res = await GET(new Request("http://localhost/x") as unknown as NextRequest, {
    params: Promise.resolve({ id: "contract-1" }),
  });
  return (await res.json()).data[0].access;
};

const statuses = () => state.rows.map(r => r.enrollment_status);

describe("blocking a contract member", () => {
  beforeEach(() => {
    state.rows = [
      row(1, "Main door", "fully_enrolled"),
      row(2, "Back door", "provisioned"),
      row(3, "Cabin", "blocked"),
    ];
    state.offline = [];
    // The door answered and refused; an unreachable door is queued instead.
    state.offlineError = "COSEC HTTP 500";
    state.calls = [];
  });

  it("blocks every non-blocked door by its access row id", async () => {
    const result = await blockMemberDoors(await loadAccess(), callRoute);

    expect(result).toEqual({ blocked: 2, queued: [], failed: [] });
    expect(state.calls.sort()).toEqual(["M1", "M2"]);
    expect(statuses()).toEqual(["blocked", "blocked", "blocked"]);
  });

  it("reports the door that failed and retries only that one", async () => {
    state.offline = ["M2"];
    const first = await blockMemberDoors(await loadAccess(), callRoute);

    expect(first.blocked).toBe(1);
    expect(first.failed).toEqual([{ label: "Back door", error: "COSEC HTTP 500" }]);
    expect(statuses()).toEqual(["blocked", "provisioned", "blocked"]);

    state.offline = [];
    state.calls = [];
    const second = await blockMemberDoors(await loadAccess(), callRoute);

    expect(second.blocked).toBe(1);
    expect(state.calls).toEqual(["M2"]);
  });

  it("passes on the route's queued message for an offline door", async () => {
    state.offline = ["M2"];
    state.offlineError = "fetch failed";
    const result = await blockMemberDoors(await loadAccess(), callRoute);

    expect(result.blocked).toBe(2);
    expect(result.failed).toEqual([]);
    expect(result.queued).toEqual([expect.stringContaining("Door is offline")]);
    expect(statuses()).toEqual(["blocked", "blocked", "blocked"]);
  });
});
