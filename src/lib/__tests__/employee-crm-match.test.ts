import { describe, it, expect } from "vitest";
import { matchCrmUsers, type MatchUser } from "../employee-crm-match";

const user = (o: Partial<MatchUser> & { id: string }): MatchUser => ({
  full_name: "Someone Else", email: null, phone: null, role: "manager", is_active: true, ...o,
});

describe("matchCrmUsers", () => {
  const emp = { full_name: "Priya Raman", email: "Priya.R@Example.com", phone: "+91 98765 43210" };

  it("matches on email ignoring case, phone by last 10 digits, and name", () => {
    const users = [
      user({ id: "a", email: "priya.r@example.com" }),
      user({ id: "b", phone: "09876543210" }),
      user({ id: "c", full_name: "priya  raman" }),
      user({ id: "d", full_name: "Unrelated", email: "x@y.com", phone: "9000000000" }),
    ];
    const res = matchCrmUsers(emp, users, new Set());
    expect(res.map((m) => [m.user.id, m.reasons])).toEqual([
      ["a", ["email"]], ["b", ["phone"]], ["c", ["name"]],
    ]);
  });

  it("ranks a multi-field match first and skips users already linked", () => {
    const users = [
      user({ id: "name-only", full_name: "Priya Raman" }),
      user({ id: "both", full_name: "Priya Raman", email: "priya.r@example.com" }),
      user({ id: "taken", email: "priya.r@example.com" }),
    ];
    const res = matchCrmUsers(emp, users, new Set(["taken"]));
    expect(res.map((m) => m.user.id)).toEqual(["both", "name-only"]);
  });

  it("does not match on a short or empty phone or name", () => {
    const res = matchCrmUsers({ full_name: "Al", email: null, phone: "123" }, [user({ id: "a", full_name: "Al", phone: "123" })], new Set());
    expect(res).toEqual([]);
  });
});
