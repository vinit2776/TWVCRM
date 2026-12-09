import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { hasStaffAccess } from "../account-access";

describe("hasStaffAccess", () => {
  it("allows an active row", () => expect(hasStaffAccess({ is_active: true })).toBe(true));
  it("blocks an inactive row", () => expect(hasStaffAccess({ is_active: false })).toBe(false));
  it("blocks a login with no staff row", () => expect(hasStaffAccess(null)).toBe(false));
  it("does not lock everyone out when the read failed", () => expect(hasStaffAccess(undefined)).toBe(true));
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
