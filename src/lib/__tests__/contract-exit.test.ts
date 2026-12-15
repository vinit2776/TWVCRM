import { describe, it, expect } from "vitest";
import {
  buildDamageInvoice, canCompleteOn, claimsLockedReason, computeSettlement, daysBetween, exitStartKind, isEarlyExit, istDateOf,
  mayApproveClaims, shouldOpenExitOnEnd, validateExitDates,
} from "../contract-exit";

describe("isEarlyExit", () => {
  it("is early only when the last day is before the contract end", () => {
    expect(isEarlyExit("2026-11-02", "2027-03-31")).toBe(true);
    expect(isEarlyExit("2027-03-31", "2027-03-31")).toBe(false);
    expect(isEarlyExit("2027-04-05", "2027-03-31")).toBe(false);
    expect(isEarlyExit("2026-11-02", null)).toBe(false);
  });
});

describe("validateExitDates", () => {
  it("rejects a last day before the notice", () => {
    expect(validateExitDates("2026-10-03", "2026-10-02")).toEqual({ ok: false, error: "The last day can't be before the notice date." });
    expect(validateExitDates("2026-10-03", "2026-10-03")).toEqual({ ok: true });
    expect(validateExitDates("bad", "2026-10-03").ok).toBe(false);
  });
});

describe("canCompleteOn", () => {
  it("opens on the last day in IST, not before", () => {
    expect(canCompleteOn("2026-11-02", new Date("2026-11-01T17:00:00Z"))).toBe(false); // 22:30 IST on 1 Nov
    expect(canCompleteOn("2026-11-02", new Date("2026-11-01T19:00:00Z"))).toBe(true);  // 00:30 IST on 2 Nov
  });
  it("uses IST calendar days", () => {
    expect(istDateOf(new Date("2026-11-01T19:00:00Z"))).toBe("2026-11-02");
    expect(daysBetween("2026-10-03", "2026-11-02")).toBe(30);
  });
});

describe("computeSettlement", () => {
  it("refunds what is left of the deposit", () => {
    const s = computeSettlement({ depositAvailable: 100000, charges: 16700, unpaidInvoices: 14160, unbilledUsage: 2360 });
    expect(s.totalDeductions).toBe(33220);
    expect(s.refund).toBe(66780);
    expect(s.customerOwes).toBe(0);
  });
  it("reports a shortfall when deductions exceed the deposit", () => {
    const s = computeSettlement({ depositAvailable: 30000, charges: 26000, unpaidInvoices: 14160, unbilledUsage: 0 });
    expect(s.refund).toBe(0);
    expect(s.customerOwes).toBe(10160);
  });
  it("is exactly zero both ways when it nets out", () => {
    const s = computeSettlement({ depositAvailable: 5000, charges: 5000, unpaidInvoices: 0, unbilledUsage: 0 });
    expect(s.refund).toBe(0);
    expect(s.customerOwes).toBe(0);
  });
  it("avoids float drift", () => {
    const s = computeSettlement({ depositAvailable: 100, charges: 0.1, unpaidInvoices: 0.2, unbilledUsage: 0 });
    expect(s.refund).toBe(99.7);
  });
});

import { releasableDeposit } from "../contract-exit";

describe("releasableDeposit", () => {
  it("releases the pool less what other contracts require", () => {
    expect(releasableDeposit(52000, 0)).toBe(52000);
    expect(releasableDeposit(80000, 50000)).toBe(30000);
    expect(releasableDeposit(50000, 66000)).toBe(0);
  });
});

describe("exitStartKind", () => {
  it("takes notice on contracts still running", () => {
    for (const s of ["active", "renewal_in_progress"]) expect(exitStartKind(s)).toBe("notice");
  });
  it("only releases the deposit on a contract that has ended", () => {
    expect(exitStartKind("terminated")).toBe("release");
    expect(exitStartKind("expired")).toBe("release");
  });
  it("offers nothing before activation or after renewal", () => {
    for (const s of ["draft", "sent", "viewed", "accepted", "rejected", "renewed"]) expect(exitStartKind(s)).toBeNull();
  });
});

describe("shouldOpenExitOnEnd", () => {
  const base = { hasLiveExit: false, otherLiveContracts: 0, depositAvailable: 45000 };
  it("opens when deposit is left and nothing else is running", () => {
    expect(shouldOpenExitOnEnd(base)).toBe(true);
  });
  it("leaves it when an exit already exists", () => {
    expect(shouldOpenExitOnEnd({ ...base, hasLiveExit: true })).toBe(false);
  });
  it("leaves it pooled when the customer has another live contract or renewal", () => {
    expect(shouldOpenExitOnEnd({ ...base, otherLiveContracts: 1 })).toBe(false);
  });
  it("leaves it when there is no deposit to return", () => {
    expect(shouldOpenExitOnEnd({ ...base, depositAvailable: 0 })).toBe(false);
  });
});

describe("buildDamageInvoice", () => {
  it("bills the approved amounts with GST and leaves waived claims out", () => {
    const inv = buildDamageInvoice([
      { charge_type: "painting", description: "Cabin 3 walls", amount: 6000, approved_amount: 6000 },
      { charge_type: "carpet_repair", description: "Burn mark", amount: 5000, approved_amount: 4000 },
      { charge_type: "missing_item", description: "2 access cards", amount: 1000, approved_amount: 0 },
    ], 18);
    expect(inv.items.map((i) => [i.description, i.total])).toEqual([
      ["Painting: Cabin 3 walls", 6000],
      ["Carpet repair: Burn mark", 4000],
    ]);
    expect(inv).toMatchObject({ subtotal: 10000, taxAmount: 1800, total: 11800 });
  });
  it("rounds the total to whole rupees", () => {
    expect(buildDamageInvoice([{ charge_type: "other", description: "x", amount: 333.33 }], 18).total).toBe(393);
  });
});

describe("claim sign-off rules", () => {
  it("locks claims once submitted", () => {
    expect(claimsLockedReason({ claims_submitted_at: null })).toBeNull();
    expect(claimsLockedReason({ claims_submitted_at: "2027-01-16T10:00:00Z" })).toMatch(/send them back/);
  });
  it("needs a manager who neither listed, changed nor submitted the claims", () => {
    const charges = [{ added_by: "floor", updated_by: null }, { added_by: "floor", updated_by: "mgr1" }];
    expect(mayApproveClaims("mgr2", { claims_submitted_by: "floor" }, charges)).toBe(true);
    expect(mayApproveClaims("mgr1", { claims_submitted_by: "floor" }, charges)).toBe(false);
    expect(mayApproveClaims("floor", { claims_submitted_by: "floor" }, charges)).toBe(false);
    expect(mayApproveClaims("mgr2", { claims_submitted_by: "mgr2" }, [])).toBe(false);
  });
});
