import { describe, expect, it } from "vitest";
import { canDecideFromList, priorityOf } from "@/lib/waiting-for-me-types";

const NOW = new Date("2026-12-16T12:00:00+05:30").getTime();
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

describe("priorityOf", () => {
  it("keeps anything a customer or landlord waits on urgent, however old", () => {
    expect(priorityOf({ created_at: daysAgo(200), someone_waiting: true }, NOW)).toBe("urgent");
  });
  it("folds other items older than 60 days away, even large ones", () => {
    expect(priorityOf({ created_at: daysAgo(61), amount: 2_28_000 }, NOW)).toBe("old");
  });
  it("makes a passed due date urgent", () => {
    expect(priorityOf({ created_at: daysAgo(10), due_date: "2026-12-05" }, NOW)).toBe("urgent");
    expect(priorityOf({ created_at: daysAgo(10), due_date: "2026-12-20" }, NOW)).toBe("routine");
  });
  it("makes ₹50,000 or more urgent", () => {
    expect(priorityOf({ created_at: daysAgo(20), amount: 50_000 }, NOW)).toBe("urgent");
    expect(priorityOf({ created_at: daysAgo(20), amount: 49_999 }, NOW)).toBe("routine");
  });
  it("splits the rest at 7 days", () => {
    expect(priorityOf({ created_at: daysAgo(3) }, NOW)).toBe("week");
    expect(priorityOf({ created_at: daysAgo(8) }, NOW)).toBe("routine");
  });
});

describe("canDecideFromList", () => {
  const decision = { approve: { method: "PATCH" as const, url: "/x" } };
  it("needs a way to decide", () => {
    expect(canDecideFromList({ purpose: "Pantry tap" })).toBe(false);
  });
  it("needs a purpose or item lines unless the kind explains itself", () => {
    expect(canDecideFromList({ decision })).toBe(false);
    expect(canDecideFromList({ decision, purpose: "  " })).toBe(false);
    expect(canDecideFromList({ decision, purpose: "Pantry tap" })).toBe(true);
    expect(canDecideFromList({ decision, lines: [{ name: "Tap" }] })).toBe(true);
    expect(canDecideFromList({ decision, self_explaining: true })).toBe(true);
  });
});
