import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { caseBillingOf, CASE_BILLING_COLUMNS } from "@/lib/case-billing";

const partner = { billing_method: "prepaid", billing_mode: "gst_direct" };

describe("caseBillingOf", () => {
  it("keeps a profile case's own terms when the partner's settings differ, both ways", () => {
    const sold = (timing: string) => caseBillingOf({
      aggregator_id: "a", billing_profile_id: "p", payment_timing: timing, billing_mode: "proforma_first",
      bill_to: "client", aggregator: partner,
    });
    expect(sold("postpaid")).toMatchObject({ postpaid: true, paysUpfront: false, invoiceType: "proforma_first", fromProfile: true });
    expect(caseBillingOf({ aggregator_id: "a", billing_profile_id: "p", payment_timing: "prepaid", billing_mode: "gst_direct",
      aggregator: { billing_method: "postpaid" } })).toMatchObject({ postpaid: false, paysUpfront: true });
  });
  it("follows the partner for a case with no profile, ignoring the case's own default type", () => {
    expect(caseBillingOf({ aggregator_id: "a", billing_mode: "proforma_first", aggregator: partner }))
      .toMatchObject({ paysUpfront: true, invoiceType: "gst_direct", fromProfile: false });
    expect(caseBillingOf({ aggregator_id: "a", aggregator: [{ billing_method: "postpaid" }] }))
      .toMatchObject({ postpaid: true, invoiceType: "gst_direct" });
  });
  it("neither pays up front nor counts as postpaid when the partner has no method, as before", () => {
    expect(caseBillingOf({ aggregator_id: "a", aggregator: {} })).toMatchObject({ postpaid: false, paysUpfront: false });
  });
  it("bills a direct client up front, proforma unless the case says otherwise", () => {
    expect(caseBillingOf({ aggregator_id: null })).toMatchObject({ paysUpfront: true, invoiceType: "proforma_first", billTo: "client" });
    expect(caseBillingOf({ aggregator_id: null, billing_mode: "gst_direct" }).invoiceType).toBe("gst_direct");
  });
});

// A reader that forgets billing_profile_id silently uses the partner's current
// settings, so check that each query that feeds the rule asks for it.
describe("queries feeding the billing rule", () => {
  it.each([
    "src/app/api/cases/[id]/leave-license/pdf/route.ts",
    "src/app/api/cases/[id]/leave-license/send/route.ts",
    "src/app/api/cases/[id]/leave-license/watermark-policy/route.ts",
    "src/app/api/cases/[id]/invoice/route.ts",
    "src/app/api/cases/[id]/partner-renewal/route.ts",
    "src/app/api/cases/renewals/route.ts",
    "src/lib/case-invoice-ref.ts",
    "src/lib/aggregator-invoicing.ts",
    "src/lib/tally-handoff-server.ts",
  ])("%s selects billing_profile_id", (file) => {
    expect(readFileSync(join(process.cwd(), file), "utf8")).toMatch(/select\([^)]*billing_profile_id|"[^"]*billing_profile_id[^"]*"|`[^`]*billing_profile_id/);
  });
  it("names every column the rule reads", () => {
    for (const c of ["aggregator_id", "billing_profile_id", "payment_timing", "billing_mode", "bill_to"]) {
      expect(CASE_BILLING_COLUMNS).toContain(c);
    }
  });
});
