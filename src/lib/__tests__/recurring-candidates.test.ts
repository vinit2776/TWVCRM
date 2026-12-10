import { describe, expect, it } from "vitest";
import { candidateKey, findRecurringCandidates, type CandidateBill } from "../procurement/recurring-candidates";

const bill = (id: string, date: string, amount: number, account: string | null = "a1", vendor = "v1"): CandidateBill => ({
  id, vendor_id: vendor, billing_account_id: account, invoice_date: date, total_amount: amount,
});
const none = { activeAccountIds: new Set<string>(), vendorsWithUnmappedRule: new Set<string>() };

describe("findRecurringCandidates", () => {
  it("finds a vendor and account billing a similar amount in several months", () => {
    const r = findRecurringCandidates([bill("1", "2026-10-03", 4000), bill("2", "2026-11-03", 4100), bill("3", "2026-12-03", 4050)], none);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ months: 3, latest_bill_id: "3", account_id: "a1" });
  });
  it("ignores a single month and two bills in the same month", () => {
    expect(findRecurringCandidates([bill("1", "2026-12-01", 4000), bill("2", "2026-12-20", 4000)], none)).toHaveLength(0);
  });
  it("ignores bills whose amounts are far apart", () => {
    expect(findRecurringCandidates([bill("1", "2026-10-03", 1000), bill("2", "2026-11-03", 9000)], none)).toHaveLength(0);
  });
  it("skips accounts that already have a pre-approval", () => {
    const r = findRecurringCandidates([bill("1", "2026-10-03", 4000), bill("2", "2026-11-03", 4000)], { ...none, activeAccountIds: new Set(["a1"]) });
    expect(r).toHaveLength(0);
  });
  it("skips vendors with an unmapped vendor-wide rule for bills without an account", () => {
    const bills = [bill("1", "2026-10-03", 4000, null), bill("2", "2026-11-03", 4000, null)];
    expect(findRecurringCandidates(bills, { ...none, vendorsWithUnmappedRule: new Set(["v1"]) })).toHaveLength(0);
    expect(findRecurringCandidates(bills, none)).toHaveLength(1);
  });
  it("keeps accounts of one vendor separate", () => {
    const r = findRecurringCandidates([
      bill("1", "2026-10-03", 4000, "a1"), bill("2", "2026-11-03", 4000, "a1"),
      bill("3", "2026-10-05", 900, "a2"), bill("4", "2026-11-05", 900, "a2"),
    ], none);
    expect(r.map((c) => c.account_id).sort()).toEqual(["a1", "a2"]);
  });
  it("leaves out a group marked not recurring, and only that one", () => {
    const bills = [
      bill("1", "2026-10-03", 4000, "a1"), bill("2", "2026-11-03", 4000, "a1"),
      bill("3", "2026-10-05", 900, null), bill("4", "2026-11-05", 900, null),
    ];
    const r = findRecurringCandidates(bills, { ...none, dismissedKeys: new Set([candidateKey("v1", null)]) });
    expect(r.map((c) => c.account_id)).toEqual(["a1"]);
  });
});
