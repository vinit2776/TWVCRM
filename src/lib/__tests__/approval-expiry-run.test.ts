import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { APPROVAL_EXPIRY_MS } from "@/lib/approval-expiry";
import {
  EXPIRY_REASON,
  emptyResult,
  planExpiryRun,
  recordOutcome,
  skipReasonFor,
  summarizeRun,
  toTarget,
} from "@/lib/approval-expiry-run-plan";
import type { WaitingItem } from "@/lib/waiting-for-me-types";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-21T06:00:00Z");
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A lapsed item unless told otherwise: clock 20 days ago, expires_at 6 days ago. */
const item = (n: number, over: Partial<WaitingItem> = {}): WaitingItem => {
  const kind = over.kind ?? "vendor_bill";
  const clock = over.clock_at ?? new Date(NOW - 20 * DAY).toISOString();
  return {
    id: `${kind}-${uuid(n)}`,
    kind,
    label: "Vendor bill",
    title: `Bill ${n}`,
    subtitle: "",
    link: "/",
    created_at: clock,
    clock_at: clock,
    expires_at: new Date(new Date(clock).getTime() + APPROVAL_EXPIRY_MS).toISOString(),
    inline: false,
    amount: 100,
    ...over,
  };
};

describe("EXPIRY_REASON", () => {
  it("is the owner's exact wording", () => {
    expect(EXPIRY_REASON).toBe("Expired: not acted on in 14 days, please raise again");
  });
});

describe("skipReasonFor", () => {
  it("leaves special clauses, zero-deposit waivers and deposit refunds for a person", () => {
    for (const kind of ["special_clause", "deposit_waiver", "deposit_refund"]) {
      expect(skipReasonFor(item(1, { kind }))).toMatch(/Needs a person/);
    }
  });
  it("never touches pinned or never-lapsing items", () => {
    expect(skipReasonFor(item(1, { pinned: { by_name: "A", at: "x" } }))).toMatch(/Pinned/);
    expect(skipReasonFor(item(1, { never_expires: true }))).toMatch(/Never lapses/);
    expect(skipReasonFor(item(1, { kind: "booking_waiver" }))).toMatch(/Never lapses/);
  });
  it("reports a kind it does not know instead of guessing", () => {
    expect(skipReasonFor(item(1, { kind: "something_new" }))).toMatch(/does not know/);
  });
  it("lets every known kind through", () => {
    for (const kind of ["vendor_bill", "task_spend", "electricity_bill", "rent_payment", "approval_request", "exit_claims"]) {
      expect(skipReasonFor(item(1, { kind }))).toBeNull();
    }
  });
});

describe("planExpiryRun", () => {
  it("takes only items whose 14 days are over", () => {
    const fresh = item(2, { clock_at: new Date(NOW - 3 * DAY).toISOString() });
    const plan = planExpiryRun([item(1), fresh], NOW);
    expect(plan.run.map((t) => t.id)).toEqual([uuid(1)]);
    expect(plan.due).toBe(1);
  });

  it("never picks pinned or never-lapsing items, even if they are old", () => {
    const pinned = item(3, { pinned: { by_name: "A", at: "x" }, expires_at: null });
    const comp = item(4, { kind: "approval_request", never_expires: true, expires_at: null });
    const plan = planExpiryRun([pinned, comp], NOW);
    expect(plan.run).toEqual([]);
    expect(plan.skipped).toEqual([]);
    expect(plan.due).toBe(0);
  });

  it("lists skipped kinds separately with their reason", () => {
    const plan = planExpiryRun([item(1), item(2, { kind: "special_clause" })], NOW);
    expect(plan.run).toHaveLength(1);
    expect(plan.skipped).toEqual([expect.objectContaining({ kind: "special_clause", id: uuid(2), why: expect.stringMatching(/PDF/) })]);
    expect(plan.due).toBe(2);
  });

  it("counts each id once, oldest first, and caps the run", () => {
    const a = item(1, { clock_at: new Date(NOW - 30 * DAY).toISOString() });
    const b = item(2, { clock_at: new Date(NOW - 40 * DAY).toISOString() });
    const c = item(3, { clock_at: new Date(NOW - 15 * DAY).toISOString() });
    const plan = planExpiryRun([a, b, c, a], NOW, 2);
    expect(plan.run.map((t) => t.id)).toEqual([uuid(2), uuid(1)]);
    expect(plan.over_cap).toBe(1);
    expect(plan.due).toBe(3);
  });

  it("uses the row id, not the list id, as the target", () => {
    expect(toTarget(item(7, { kind: "task_spend" })).id).toBe(uuid(7));
  });
});

describe("recordOutcome and summarizeRun", () => {
  it("files each outcome in its own list", () => {
    const r = emptyResult(false);
    const t = toTarget(item(1));
    recordOutcome(r, t, { status: "expired" });
    recordOutcome(r, t, { status: "already_decided" });
    recordOutcome(r, t, { status: "skipped", why: "x" });
    recordOutcome(r, t, { status: "failed", error: "boom" });
    expect([r.expired.length, r.already_decided.length, r.skipped.length, r.failed.length]).toEqual([1, 1, 1, 1]);
    expect(r.skipped[0].why).toBe("x");
    expect(r.failed[0].error).toBe("boom");
    r.left_for_next_run = 4;
    expect(summarizeRun(r)).toBe("1 expired, 1 already decided, 1 skipped, 1 failed, 4 left for the next run");
  });
  it("says 'would expire' on a dry run", () => {
    expect(summarizeRun(emptyResult(true))).toBe("0 would expire");
  });
});

// ── The run, against a fake database ───────────────────────────────────────

const dryRunItems: WaitingItem[] = [];
vi.mock("@/lib/approval-expiry-dry-run", () => ({
  loadExpiryDryRun: vi.fn(async () => ({ now: NOW, lapseToday: dryRunItems, lapseSoon: [], counted: 0, pinned: 0, failed_kinds: [] })),
}));
vi.mock("@/lib/audit", () => ({ logAudit: vi.fn(async () => undefined) }));
vi.mock("@/lib/notify-rejected", () => ({ notifyRequesterRejected: vi.fn(async () => undefined) }));
vi.mock("@/lib/escalation-reject", () => ({ applyEscalationReject: vi.fn(async () => undefined) }));
vi.mock("@/lib/electricity-reject", () => ({ ELECTRICITY_REJECT_SELECT: "*", rejectElectricityBill: vi.fn() }));
vi.mock("@/lib/exit-settlement-server", () => ({ loadSettlementForAction: vi.fn(), getLiveSettlement: vi.fn(), returnExitSettlement: vi.fn() }));
vi.mock("@/lib/task-spend-server", () => ({ recordSpendDecision: vi.fn(async () => undefined) }));

interface Op { table: string; kind: "select" | "update"; patch?: Record<string, unknown>; filters: [string, string, unknown][] }

/** rows: what a read of table/id returns. updatesChange: whether a guarded update matches a row. */
function fakeDb(rows: Record<string, Record<string, unknown> | null>, updatesChange: (table: string) => boolean | Error = () => true) {
  const ops: Op[] = [];
  const db = {
    from(table: string) {
      const op: Op = { table, kind: "select", filters: [] };
      ops.push(op);
      const q = {
        select: () => q,
        update: (patch: Record<string, unknown>) => { op.kind = "update"; op.patch = patch; return q; },
        eq: (c: string, v: unknown) => { op.filters.push(["eq", c, v]); return q; },
        is: (c: string, v: unknown) => { op.filters.push(["is", c, v]); return q; },
        not: (c: string, _o: string, v: unknown) => { op.filters.push(["not", c, v]); return q; },
        in: (c: string, v: unknown) => { op.filters.push(["in", c, v]); return q; },
        maybeSingle: async () => ({ data: rows[table] ?? null, error: null }),
        then: (resolve: (v: { data: unknown; error: unknown }) => unknown) => {
          if (op.kind !== "update") return resolve({ data: [], error: null });
          const r = updatesChange(table);
          if (r instanceof Error) return resolve({ data: null, error: { message: r.message } });
          return resolve({ data: r ? [{ id: "x" }] : [], error: null });
        },
      };
      return q;
    },
  };
  return { db: db as unknown as SupabaseClient, ops };
}

describe("runApprovalExpiry", () => {
  beforeEach(() => {
    dryRunItems.length = 0;
    vi.clearAllMocks();
  });

  it("rejects a pending vendor bill only while it is still pending, with the expiry reason and no notice", async () => {
    const { runApprovalExpiry } = await import("@/lib/approval-expiry-run");
    dryRunItems.push(item(1));
    const { db, ops } = fakeDb({ vendor_bills: { id: uuid(1), approval_status: "pending", electricity_bill_id: null, bill_number: "B-1", created_by: uuid(9) } });
    const r = await runApprovalExpiry(db, { dryRun: false, now: NOW });
    expect(r.expired).toHaveLength(1);
    const upd = ops.find((o) => o.kind === "update")!;
    expect(upd.patch).toMatchObject({ approval_status: "rejected", rejection_reason: EXPIRY_REASON, approved_by: null });
    expect(upd.filters).toContainEqual(["eq", "approval_status", "pending"]);
    const { notifyRequesterRejected } = await import("@/lib/notify-rejected");
    expect(notifyRequesterRejected).not.toHaveBeenCalled();
  });

  it("treats zero rows updated as already decided", async () => {
    const { runApprovalExpiry } = await import("@/lib/approval-expiry-run");
    dryRunItems.push(item(1));
    const { db } = fakeDb({ vendor_bills: { id: uuid(1), approval_status: "pending", electricity_bill_id: null } }, () => false);
    const r = await runApprovalExpiry(db, { dryRun: false, now: NOW });
    expect(r.already_decided).toHaveLength(1);
    expect(r.expired).toHaveLength(0);
    const { notifyRequesterRejected } = await import("@/lib/notify-rejected");
    expect(notifyRequesterRejected).not.toHaveBeenCalled();
  });

  it("lapses an electricity bill and a task spend silently", async () => {
    const { runApprovalExpiry } = await import("@/lib/approval-expiry-run");
    const { rejectElectricityBill } = await import("@/lib/electricity-reject");
    const { recordSpendDecision } = await import("@/lib/task-spend-server");
    vi.mocked(rejectElectricityBill).mockResolvedValue({ updated: true, payableRejected: false });
    dryRunItems.push(item(1, { kind: "electricity_bill" }), item(2, { kind: "task_spend" }));
    const { db } = fakeDb({
      electricity_bills: { id: uuid(1), bill_side: "landlord", status: "draft", rejected_at: null },
      purchase_requests: { id: uuid(2), status: "submitted", facility_issue_id: uuid(8), requested_by: uuid(9) },
    });
    await runApprovalExpiry(db, { dryRun: false, now: NOW });
    expect(rejectElectricityBill).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ silent: true }));
    expect(recordSpendDecision).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ silent: true }));
  });

  it("skips an electricity-linked vendor bill", async () => {
    const { runApprovalExpiry } = await import("@/lib/approval-expiry-run");
    dryRunItems.push(item(1));
    const { db, ops } = fakeDb({ vendor_bills: { id: uuid(1), approval_status: "pending", electricity_bill_id: uuid(5) } });
    const r = await runApprovalExpiry(db, { dryRun: false, now: NOW });
    expect(r.skipped).toEqual([expect.objectContaining({ id: uuid(1), why: expect.stringMatching(/electricity bill/) })]);
    expect(ops.some((o) => o.kind === "update")).toBe(false);
  });

  it("writes nothing on a dry run", async () => {
    const { runApprovalExpiry } = await import("@/lib/approval-expiry-run");
    dryRunItems.push(item(1), item(2, { kind: "rent_payment" }));
    const { db, ops } = fakeDb({
      vendor_bills: { id: uuid(1), approval_status: "pending", electricity_bill_id: null },
      lease_payments: { id: uuid(2), status: "on_hold" },
    });
    const r = await runApprovalExpiry(db, { dryRun: true, now: NOW });
    expect(r.expired).toHaveLength(2);
    expect(ops.some((o) => o.kind === "update")).toBe(false);
  });

  it("cancels rent guarded on the status it read (pending or on hold)", async () => {
    const { runApprovalExpiry } = await import("@/lib/approval-expiry-run");
    dryRunItems.push(item(2, { kind: "rent_payment" }));
    const { db, ops } = fakeDb({ lease_payments: { id: uuid(2), status: "on_hold" } });
    const r = await runApprovalExpiry(db, { dryRun: false, now: NOW });
    expect(r.expired).toHaveLength(1);
    const upd = ops.find((o) => o.kind === "update")!;
    expect(upd.patch).toMatchObject({ status: "cancelled", cancelled_reason: EXPIRY_REASON, cancelled_by: null });
    expect(upd.filters).toContainEqual(["eq", "status", "on_hold"]);
  });

  it("keeps going when one item fails", async () => {
    const { runApprovalExpiry } = await import("@/lib/approval-expiry-run");
    dryRunItems.push(item(1), item(2, { kind: "rent_payment" }));
    const { db } = fakeDb(
      { vendor_bills: { id: uuid(1), approval_status: "pending", electricity_bill_id: null }, lease_payments: { id: uuid(2), status: "pending" } },
      (t) => (t === "vendor_bills" ? new Error("boom") : true),
    );
    const r = await runApprovalExpiry(db, { dryRun: false, now: NOW });
    expect(r.failed).toEqual([expect.objectContaining({ kind: "vendor_bill", error: expect.stringMatching(/boom/) })]);
    expect(r.expired).toEqual([expect.objectContaining({ kind: "rent_payment" })]);
  });

  it("leaves a paid-earlier task spend for a person", async () => {
    const { runApprovalExpiry } = await import("@/lib/approval-expiry-run");
    dryRunItems.push(item(3, { kind: "task_spend" }));
    const { db, ops } = fakeDb({ purchase_requests: { id: uuid(3), status: "submitted", spend_paid_on: "2026-12-01", facility_issue_id: uuid(8) } });
    const r = await runApprovalExpiry(db, { dryRun: false, now: NOW });
    expect(r.skipped[0].why).toMatch(/past payment/);
    expect(ops.some((o) => o.kind === "update")).toBe(false);
  });
});
