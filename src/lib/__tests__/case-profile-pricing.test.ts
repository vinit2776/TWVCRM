import { describe, expect, it } from "vitest";
import { priceCaseUnderProfile, type ProfileLookup } from "../case-profile-pricing";

const profile = (o: Partial<ProfileLookup["profile"]> = {}): ProfileLookup["profile"] => ({
  id: "p1", aggregator_id: "A", version: 1, pricing_mode: "fixed", bill_to: "aggregator",
  payment_timing: "postpaid", invoice_type: "gst_direct", payment_due_days: 15, invoice_email: null,
  effective_from: "2026-01-01", ...o,
});
const line = { purpose: "gst_registration", location_id: null, term_months: 11, term_extra_days: 0, fee: 10000, keep_percentage: null };
const input = { purpose: "gst_registration", locationId: null, termMonths: 11, termExtraDays: 0 };

describe("priceCaseUnderProfile", () => {
  it("no profile leaves the old path in charge", () => {
    expect(priceCaseUnderProfile([], "2026-12-06", input)).toEqual({ kind: "none" });
    expect(priceCaseUnderProfile([{ profile: profile({ effective_from: "2027-01-01" }), lines: [line] }], "2026-12-06", input)).toEqual({ kind: "none" });
  });
  it("fixed: server fee wins over a typed one, and the case is stamped", () => {
    const r = priceCaseUnderProfile([{ profile: profile(), lines: [line] }], "2026-12-06", { ...input, typedRate: 1 });
    expect(r).toMatchObject({ kind: "priced", fields: { rate: 10000, payment_timing: "postpaid", billing_mode: "gst_direct", bill_to: "aggregator", billing_profile_id: "p1" } });
  });
  it("no matching line is an error", () => {
    const r = priceCaseUnderProfile([{ profile: profile(), lines: [line] }], "2026-12-06", { ...input, termMonths: 24 });
    expect(r.kind).toBe("error");
  });
  it("per_case needs a choice", () => {
    const l = [{ profile: profile({ bill_to: "per_case" }), lines: [line] }];
    expect(priceCaseUnderProfile(l, "2026-12-06", input).kind).toBe("error");
    expect(priceCaseUnderProfile(l, "2026-12-06", { ...input, billTo: "client" })).toMatchObject({ kind: "priced", fields: { bill_to: "client" } });
  });
  it("ratio billed to the aggregator bills the kept share", () => {
    const l = [{ profile: profile({ pricing_mode: "ratio" }), lines: [{ ...line, fee: 12000, keep_percentage: 40 }] }];
    expect(priceCaseUnderProfile(l, "2026-12-06", input)).toMatchObject({ kind: "priced", fields: { rate: 4800, customer_price: 12000 } });
  });
  it("variable uses the typed fee and refuses none", () => {
    const l = [{ profile: profile({ pricing_mode: "variable" }), lines: [] }];
    expect(priceCaseUnderProfile(l, "2026-12-06", input).kind).toBe("error");
    expect(priceCaseUnderProfile(l, "2026-12-06", { ...input, typedRate: 7500 })).toMatchObject({ kind: "priced", fields: { rate: 7500 } });
  });
  it("uses the latest version in force", () => {
    const l = [
      { profile: profile({ version: 1 }), lines: [{ ...line, fee: 1 }] },
      { profile: profile({ id: "p2", version: 2, effective_from: "2026-06-01" }), lines: [{ ...line, fee: 2 }] },
    ];
    expect(priceCaseUnderProfile(l, "2026-12-06", input)).toMatchObject({ fields: { rate: 2, billing_profile_id: "p2" } });
  });
});
