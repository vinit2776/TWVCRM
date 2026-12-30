import { describe, expect, it } from "vitest";
import { disputeAudience, sortIssues, taskDescription, taskTitle, type CustomerIssue } from "@/lib/collection-issues";

const issue = (id: string, open: boolean, createdAt: string): CustomerIssue => ({
  type: "task", id, title: id, reference: id, status: open ? "new" : "closed", open,
  callId: null, createdAt, assignee: null, href: "/",
});

describe("sortIssues", () => {
  it("puts open issues first, newest first within each", () => {
    const sorted = sortIssues([
      issue("closed-new", false, "2026-12-30"),
      issue("open-old", true, "2026-12-01"),
      issue("open-new", true, "2026-12-20"),
    ]);
    expect(sorted.map((i) => i.id)).toEqual(["open-new", "open-old", "closed-new"]);
  });
});

describe("taskTitle", () => {
  it("uses the customer and the first line of the notes", () => {
    expect(taskTitle("Acme", "AC not cooling\nsince Monday")).toBe("Acme: AC not cooling");
  });
  it("cuts a long one", () => {
    const title = taskTitle("Acme", "x".repeat(300));
    expect(title).toHaveLength(100);
    expect(title.endsWith("…")).toBe(true);
  });
});

describe("taskDescription", () => {
  it("says who was spoken to, who logged it and which invoices", () => {
    const text = taskDescription({ notes: "No internet", contactName: "Priya", contactPhone: "999", loggedBy: "Asha", invoices: ["A-1", "A-2"] });
    expect(text).toContain("No internet");
    expect(text).toContain("payment call with Priya (999), logged by Asha");
    expect(text).toContain("A-1, A-2");
  });
});

describe("disputeAudience", () => {
  it("asks the sales owner and accounts, once each", () => {
    expect(disputeAudience("s", ["a", "s"])).toEqual({ audience: "users", audience_user_ids: ["s", "a"] });
  });
  it("asks everyone when neither exists", () => {
    expect(disputeAudience(null, [])).toEqual({ audience: "all" });
  });
});
