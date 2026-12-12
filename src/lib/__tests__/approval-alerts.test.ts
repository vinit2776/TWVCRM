import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/push", () => ({ sendPushToUsers: vi.fn() }));
vi.mock("@/lib/waiting-for-me", () => ({ loadWaitingForMe: vi.fn() }));
vi.mock("@/lib/in-app-notifications", () => ({ createNotificationsForUsers: vi.fn() }));

import { pickOverdueToNudge, reminderLine } from "@/lib/approval-alerts";
import { formatWaited, isLate, type WaitingItem } from "@/lib/waiting-for-me-types";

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
    expect(r.body).toContain("1 overdue");
    expect(r.body).toContain("Oldest one");
  });
  it("uses the singular and skips the late note when nothing is late", () => {
    const r = reminderLine([item(2, "Only")]);
    expect(r.title).toBe("1 approval waiting for you");
    expect(r.body).toBe("Oldest: Only");
  });
});

describe("short-deadline approvals", () => {
  const voucher = (minutesAgo: number): WaitingItem => ({
    ...item(0, "Voucher replacement"),
    id: `v-${minutesAgo}`,
    created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    late_after_ms: 60 * 60_000,
  });

  it("goes late after its own deadline, not after a day", () => {
    expect(isLate(voucher(50))).toBe(false);
    expect(isLate(voucher(70))).toBe(true);
  });

  it("only nudges short-deadline items that are overdue", () => {
    const picked = pickOverdueToNudge([voucher(70), voucher(20), item(30)]);
    expect(picked.map((i) => i.id)).toEqual(["v-70"]);
  });

  it("counts a short-deadline item in the reminder as overdue", () => {
    expect(reminderLine([voucher(70)]).body).toContain("1 overdue");
  });
});

describe("formatWaited", () => {
  it("uses minutes, hours then days", () => {
    expect(formatWaited(12 * 60_000)).toBe("12 min");
    expect(formatWaited(3 * 3600_000)).toBe("3 h");
    expect(formatWaited(49 * 3600_000)).toBe("2 d");
  });
});
