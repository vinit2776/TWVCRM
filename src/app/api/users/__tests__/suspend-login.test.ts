/** Suspending a user must block their login, not only flip the flag. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  banCalls: [] as [string, { ban_duration?: string }][],
  banError: null as { message: string } | null,
}));

vi.mock("@/lib/supabase/server", () => {
  const target = { id: "user-2", auth_id: "auth-2", role: "sales_rep", is_active: true };
  const caller = { id: "user-1", role: "admin", is_active: true };
  const table = () => {
    let col = "";
    const q = {
      select: () => q,
      update: () => q,
      eq: (c: string) => ((col = c), q),
      single: async () => ({ data: col === "auth_id" ? caller : target, error: null }),
    };
    return q;
  };
  const client = {
    auth: {
      getUser: async () => ({ data: { user: { id: "auth-1" } } }),
      admin: {
        updateUserById: async (id: string, attrs: { ban_duration?: string }) => {
          state.banCalls.push([id, attrs]);
          return { error: state.banError };
        },
      },
    },
    from: table,
  };
  return { createClient: async () => client, createAdminClient: () => client };
});
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), diffChanges: vi.fn(() => ({})) }));
vi.mock("@/lib/staff-access", () => ({ applyUserActiveChange: vi.fn(async () => null) }));

import { PATCH as editMember } from "@/app/api/team/[id]/route";
import { PATCH as editUser } from "@/app/api/users/[id]/route";

const req = (body: unknown) =>
  new Request("http://localhost/x", { method: "PATCH", body: JSON.stringify(body) }) as unknown as NextRequest;
const params = { params: Promise.resolve({ id: "user-2" }) };

describe.each([
  ["PATCH /api/team/[id]", editMember],
  ["PATCH /api/users/[id]", editUser],
])("%s", (_name, patch) => {
  beforeEach(() => {
    state.banCalls = [];
    state.banError = null;
  });

  it("bans the login on suspend", async () => {
    const res = await patch(req({ is_active: false }), params);
    expect(state.banCalls).toEqual([["auth-2", { ban_duration: "876000h" }]]);
    expect((await res.json()).warning).toBeNull();
  });

  it("lifts the ban on activate", async () => {
    await patch(req({ is_active: true }), params);
    expect(state.banCalls).toEqual([["auth-2", { ban_duration: "none" }]]);
  });

  it("leaves the login alone on a role change", async () => {
    await patch(req({ role: "manager" }), params);
    expect(state.banCalls).toEqual([]);
  });

  it("warns when the login could not be blocked", async () => {
    state.banError = { message: "boom" };
    const res = await patch(req({ is_active: false }), params);
    expect((await res.json()).warning).toContain("could not be blocked");
  });
});
