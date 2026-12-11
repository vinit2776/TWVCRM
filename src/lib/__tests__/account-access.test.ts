import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { hasStaffAccess, INACTIVE_MESSAGE } from "../account-access";

describe("hasStaffAccess", () => {
  it("allows an active row", () => expect(hasStaffAccess({ is_active: true })).toBe(true));
  it("blocks an inactive row", () => expect(hasStaffAccess({ is_active: false })).toBe(false));
  it("blocks a login with no staff row", () => expect(hasStaffAccess(null)).toBe(false));
  it("does not lock everyone out when the read failed", () => expect(hasStaffAccess(undefined)).toBe(true));
});

describe("turned-away message", () => {
  it("middleware redirects with the reason the login page reads", () => {
    const mw = readFileSync("src/lib/supabase/middleware.ts", "utf8");
    expect(mw).toMatch(/searchParams\.set\("reason", INACTIVE_REASON\)/);
    const login = readFileSync("src/app/(auth)/login/page.tsx", "utf8");
    expect(login).toMatch(/INACTIVE_REASON/);
    expect(INACTIVE_MESSAGE).toMatch(/admin/i);
  });
});

describe("signup is closed", () => {
  it("new-login trigger inserts inactive rows", () => {
    const sql = readFileSync("supabase/migrations/00798_new_logins_inactive_by_default.sql", "utf8");
    expect(sql).toMatch(/is_active\)\s*VALUES[\s\S]*false\s*\)/);
  });
  it("admin-created staff are explicitly activated", () => {
    const src = readFileSync("src/app/api/team/route.ts", "utf8");
    expect(src).toMatch(/\.update\(\{[^}]*is_active: true/);
  });
  it("no page calls signUp", () => {
    expect(() => readFileSync("src/app/(auth)/signup/page.tsx")).toThrow();
  });
});
