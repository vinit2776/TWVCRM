/**
 * The three routes that write public.users with the service role. RLS no
 * longer lets a signed-in user write role / is_active (migration 00788), so
 * these checks are the only door left: active admins only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  caller: null as { role: string; is_active: boolean | null } | null,
  adminClientUsed: false,
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "auth-1" } } }) },
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: state.caller }) }) }),
    }),
  }),
  createAdminClient: () => {
    state.adminClientUsed = true;
    throw new Error("service role reached");
  },
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(), diffChanges: vi.fn() }));

import { POST as createUser } from "@/app/api/team/route";
import { PATCH as editMember } from "@/app/api/team/[id]/route";
import { PATCH as editUser } from "@/app/api/users/[id]/route";

const req = () =>
  new Request("http://localhost/x", {
    method: "POST",
    body: JSON.stringify({ role: "admin", is_active: true }),
  }) as unknown as NextRequest;
const params = { params: Promise.resolve({ id: "user-2" }) };

const routes: [string, () => Promise<Response>][] = [
  ["POST /api/team", () => createUser(req())],
  ["PATCH /api/team/[id]", () => editMember(req(), params)],
  ["PATCH /api/users/[id]", () => editUser(req(), params)],
];

describe.each(routes)("%s", (_name, call) => {
  beforeEach(() => {
    state.adminClientUsed = false;
  });

  it.each([
    ["a deactivated admin", { role: "admin", is_active: false }],
    ["an admin with no active flag", { role: "admin", is_active: null }],
    ["an active manager", { role: "manager", is_active: true }],
    ["a sales rep", { role: "sales_rep", is_active: true }],
    ["a login with no user row", null],
  ])("refuses %s", async (_who, caller) => {
    state.caller = caller;
    const res = await call();
    expect(res.status).toBe(403);
    expect(state.adminClientUsed).toBe(false);
  });
});
