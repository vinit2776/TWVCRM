import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/push", () => ({ sendPushToUsers: vi.fn() }));
vi.mock("@/lib/waiting-for-me", () => ({ loadWaitingForMe: vi.fn() }));

import { reminderLine } from "@/lib/approval-alerts";
import { isLate, type WaitingItem } from "@/lib/waiting-for-me-types";

const item = (hoursAgo: number, title = "Bill 1"): WaitingItem => ({
  id: `x-${hoursAgo}`,
  kind: "x",
  label: "Vendor bill",
  title,
  subtitle: "",
  link: "/approvals",
  created_at: new Date(Date.now() - hoursAgo * 3600_000).toISOString(),
  inline: false,
});

describe("isLate", () => {
  it("is late only after a full day", () => {
    expect(isLate(item(23))).toBe(false);
    expect(isLate(item(25))).toBe(true);
  });
});

describe("reminderLine", () => {
  it("counts and names the oldest", () => {
    const r = reminderLine([item(30, "Oldest one"), item(2)]);
    expect(r.title).toBe("2 approvals waiting for you");
    expect(r.body).toContain("1 waiting more than a day");
    expect(r.body).toContain("Oldest one");
  });
  it("uses the singular and skips the late note when nothing is late", () => {
    const r = reminderLine([item(2, "Only")]);
    expect(r.title).toBe("1 approval waiting for you");
    expect(r.body).toBe("Oldest: Only");
  });
});
