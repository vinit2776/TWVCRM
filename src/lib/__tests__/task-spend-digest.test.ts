import { describe, expect, it } from "vitest";
import { DIGEST_STUCK_LIMIT, taskSpendDigestHtml } from "@/lib/task-spend-digest";
import type { SpendTotals, StuckSpend, TaskSpendSummary } from "@/lib/task-spend-summary";

const totals = (over: Partial<SpendTotals> = {}): SpendTotals => ({ awaiting: 0, approved: 0, to_repay: 0, paid: 0, count: 0, rejected: 0, ...over });
const spend = (over: Partial<StuckSpend> = {}): StuckSpend => ({
  pr_id: "1", pr_number: "PR-1", issue_id: "i1", issue_number: "TSK-1", title: "Lift sensor", centre: "HSR",
  amount: 1000, label: "Approval waiting", days: 3, overdue: true, waiting_on: "An admin", next_step: "", contacts: [], ...over,
});
const summary = (over: Partial<TaskSpendSummary> = {}): TaskSpendSummary => ({
  month: "2026-12", centres: [], totals: totals(), tasks: 0, stuck: [], ...over,
});

describe("taskSpendDigestHtml", () => {
  it("is left out when there is nothing to say", () => {
    expect(taskSpendDigestHtml(null)).toBe("");
    expect(taskSpendDigestHtml(summary())).toBe("");
  });

  it("lists stuck spends with who they wait on, escaping task titles", () => {
    const html = taskSpendDigestHtml(summary({ stuck: [spend({ title: "<b>x</b>" }), spend({ overdue: false, days: 0 })] }));
    expect(html).toContain("Task Spend (2 stuck, 1 overdue)");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain("3d overdue");
    expect(html).toContain("waiting on An admin");
    expect(html).not.toContain("so far");
  });

  it("caps the list", () => {
    const html = taskSpendDigestHtml(summary({ stuck: Array.from({ length: DIGEST_STUCK_LIMIT + 3 }, () => spend()) }));
    expect(html).toContain("and 3 more");
  });

  it("shows the month line with the biggest centre first", () => {
    const html = taskSpendDigestHtml(summary({
      totals: totals({ paid: 500, awaiting: 2500, count: 2 }),
      tasks: 2,
      centres: [
        { name: "Alpha", totals: totals({ paid: 500, count: 1 }) },
        { name: "Beta", totals: totals({ awaiting: 2500, count: 1 }) },
      ],
    }));
    expect(html).toContain("December so far");
    expect(html).toContain("asked ₹3,000 on 2 tasks · paid ₹500");
    expect(html.indexOf("Beta")).toBeLessThan(html.indexOf("Alpha"));
  });
});
