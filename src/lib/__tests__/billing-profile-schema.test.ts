import { describe, expect, it } from "vitest";
import { billingProfileSchema } from "../billing-profile-schema";

const base = {
  pricing_mode: "fixed",
  bill_to: "aggregator",
  payment_timing: "postpaid",
  invoice_type: "gst_direct",
  payment_due_days: 15,
  effective_from: "2026-12-06",
  reason: "New agreement",
  lines: [{ purpose: "gst_registration", location_id: null, term_months: 11, term_extra_days: 0, fee: 10000, keep_percentage: null }],
};
const msg = (v: unknown) => {
  const r = billingProfileSchema.safeParse(v);
  return r.success ? null : r.error.issues.map((i) => i.message).join("; ");
};

describe("billingProfileSchema", () => {
  it("accepts a valid fixed profile", () => expect(msg(base)).toBeNull());
  it("requires every choice", () => {
    for (const k of ["pricing_mode", "bill_to", "payment_timing", "invoice_type", "payment_due_days", "effective_from", "reason"]) {
      const { [k]: _omit, ...rest } = base as Record<string, unknown>;
      void _omit;
      expect(msg(rest), k).not.toBeNull();
    }
  });
  it("rejects a blank reason", () => expect(msg({ ...base, reason: "  " })).not.toBeNull());
  it("rejects duplicate lines", () => expect(msg({ ...base, lines: [base.lines[0], base.lines[0]] })).toMatch(/same purpose/));
  it("fixed needs lines and no share", () => {
    expect(msg({ ...base, lines: [] })).toMatch(/at least one/);
    expect(msg({ ...base, lines: [{ ...base.lines[0], keep_percentage: 40 }] })).toMatch(/no share/);
  });
  it("ratio needs a share between 1 and 99", () => {
    const ratio = { ...base, pricing_mode: "ratio" };
    expect(msg(ratio)).toMatch(/share/);
    expect(msg({ ...ratio, lines: [{ ...base.lines[0], keep_percentage: 100 }] })).not.toBeNull();
    expect(msg({ ...ratio, lines: [{ ...base.lines[0], keep_percentage: 0 }] })).not.toBeNull();
    expect(msg({ ...ratio, lines: [{ ...base.lines[0], keep_percentage: 40 }] })).toBeNull();
  });
  it("variable takes no lines", () => {
    expect(msg({ ...base, pricing_mode: "variable" })).toMatch(/no price lines/);
    expect(msg({ ...base, pricing_mode: "variable", lines: [] })).toBeNull();
  });
  it("accepts per_case billing and rejects days beyond 30", () => {
    expect(msg({ ...base, bill_to: "per_case" })).toBeNull();
    expect(msg({ ...base, lines: [{ ...base.lines[0], term_extra_days: 31 }] })).not.toBeNull();
  });
});
