import { describe, expect, it } from "vitest";
import {
  activeProfile,
  findLine,
  priceCase,
  resolveCaseBilling,
  type BillingProfileLine,
} from "../vo-billing-profile";

const line = (o: Partial<BillingProfileLine>): BillingProfileLine => ({
  purpose: "gst_registration",
  location_id: null,
  term_months: 11,
  term_extra_days: 0,
  fee: 10000,
  keep_percentage: null,
  ...o,
});
const req = { purpose: "gst_registration", locationId: "L1", termMonths: 11, termExtraDays: 0 };
const fixed = { id: "p1", version: 1, pricing_mode: "fixed" as const, bill_to: "aggregator" as const };

describe("activeProfile", () => {
  const ps = [
    { effective_from: "2026-01-01", version: 1 },
    { effective_from: "2026-06-01", version: 2 },
    { effective_from: "2026-06-01", version: 3 },
    { effective_from: "2027-01-01", version: 4 },
  ];
  it("picks latest effective date then highest version", () => {
    expect(activeProfile(ps, "2026-12-06")?.version).toBe(3);
    expect(activeProfile(ps, "2026-03-01")?.version).toBe(1);
  });
  it("returns null before the first profile", () => {
    expect(activeProfile(ps, "2025-12-31")).toBeNull();
  });
});

describe("findLine", () => {
  it("prefers the exact location, then any location", () => {
    const lines = [line({ fee: 9000 }), line({ location_id: "L1", fee: 12000 })];
    expect(findLine(lines, req)?.fee).toBe(12000);
    expect(findLine(lines, { ...req, locationId: "L2" })?.fee).toBe(9000);
  });
  it("matches the term exactly, days included", () => {
    const lines = [line({ term_extra_days: 29 })];
    expect(findLine(lines, req)).toBeNull();
    expect(findLine(lines, { ...req, termExtraDays: 29 })).not.toBeNull();
  });
});

describe("priceCase", () => {
  it("fixed: one upfront fee, never multiplied by the term", () => {
    const r = priceCase(fixed, [line({ term_months: 36, fee: 15000 })], { ...req, termMonths: 36 });
    expect(r).toMatchObject({ ok: true, fee: 15000, customerPrice: null });
  });
  it("no matching line is an error", () => {
    const r = priceCase(fixed, [line({ purpose: "branch_office" })], req);
    expect(r.ok).toBe(false);
  });
  it("ratio billed to the aggregator bills its kept share", () => {
    const profile = { ...fixed, pricing_mode: "ratio" as const };
    const r = priceCase(profile, [line({ fee: 12345.67, keep_percentage: 40 })], req);
    expect(r).toMatchObject({ ok: true, customerPrice: 12345.67, fee: 4938.27, keepPercentage: 40 });
  });
  it("ratio billed to the client bills the customer price", () => {
    const profile = { ...fixed, pricing_mode: "ratio" as const, bill_to: "client" as const };
    const r = priceCase(profile, [line({ fee: 12000, keep_percentage: 40 })], req);
    expect(r).toMatchObject({ ok: true, fee: 12000, customerPrice: 12000 });
  });
  it("per_case ratio with no choice is unresolved", () => {
    const profile = { ...fixed, pricing_mode: "ratio" as const, bill_to: "per_case" as const };
    const lines = [line({ keep_percentage: 40 })];
    expect(priceCase(profile, lines, req).ok).toBe(false);
    expect(priceCase(profile, lines, { ...req, billTo: "client" }).ok).toBe(true);
  });
  it("variable needs a typed price", () => {
    const profile = { ...fixed, pricing_mode: "variable" as const };
    expect(priceCase(profile, [], req).ok).toBe(false);
    expect(priceCase(profile, [], { ...req, typedPrice: 0 }).ok).toBe(false);
    expect(priceCase(profile, [], { ...req, typedPrice: 8000.5 })).toMatchObject({ ok: true, fee: 8000.5 });
  });
});

describe("resolveCaseBilling", () => {
  const agg = { billing_method: "postpaid" as const, billing_mode: "gst_direct" as const };
  const base = { billing_profile_id: null, payment_timing: null, billing_mode: null, bill_to: null, aggregator_id: "A1" };
  it("uses the case snapshot over the aggregator columns", () => {
    const r = resolveCaseBilling(
      { ...base, billing_profile_id: "p1", payment_timing: "prepaid", billing_mode: "proforma_first", bill_to: "client" },
      agg
    );
    expect(r).toEqual({ timing: "prepaid", invoiceType: "proforma_first", billTo: "client", source: "case_snapshot" });
  });
  it("falls back to the aggregator for older cases", () => {
    expect(resolveCaseBilling(base, agg)).toMatchObject({
      timing: "postpaid",
      invoiceType: "gst_direct",
      billTo: "aggregator",
      source: "aggregator_legacy",
    });
  });
  it("a prepaid legacy case with no bill_to is unresolved", () => {
    const r = resolveCaseBilling(base, { ...agg, billing_method: "prepaid" });
    expect(r.billTo).toBeNull();
  });
  it("direct clients are billed up front to the client", () => {
    expect(resolveCaseBilling({ ...base, aggregator_id: null, billing_mode: "proforma_first" }, null)).toMatchObject({
      timing: "prepaid",
      billTo: "client",
      source: "direct",
    });
  });
});
