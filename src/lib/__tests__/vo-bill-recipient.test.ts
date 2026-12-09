import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { voRecipient } from "@/lib/vo-bill-recipient";
import { computeCaseInvoice } from "@/lib/case-invoicing";

const aggregator = { id: "a", name: "Partner", primary_email: "accounts@partner.test", primary_phone: "1" };
const kase = { id: "c", bill_to: "aggregator", client_name: "Asha", client_email: "asha@client.test", aggregator };

describe("voRecipient", () => {
  it("bills the aggregator when the case says so, at the profile's address if it names one", () => {
    expect(voRecipient({ case: kase })).toMatchObject({ company: "Partner", email: "accounts@partner.test" });
    expect(voRecipient({ case: { ...kase, billing_profile: { invoice_email: "billing@partner.test" } } })?.email)
      .toBe("billing@partner.test");
  });
  it("bills the end client otherwise, never at the aggregator's address", () => {
    const r = voRecipient({ case: { ...kase, bill_to: "client", billing_profile: { invoice_email: "billing@partner.test" } } });
    expect(r).toMatchObject({ company: "Asha", email: "asha@client.test" });
  });
  it("bills a combined statement to its aggregator", () => {
    expect(voRecipient({ aggregator })).toMatchObject({ company: "Partner", email: "accounts@partner.test" });
    expect(voRecipient({})).toBeNull();
  });
});

describe("case invoice line", () => {
  it("names the case once, with the client and term", () => {
    const r = computeCaseInvoice({
      id: "c", case_number: "TWV-CASE-0042", rate: 100, start_date: "2027-01-01", tenure_months: 11, tenure_extra_days: 29,
      case_source: "direct", bill_to: null, client_gst_number: null, client_name: "Asha", client_company_name: null, aggregator: null,
    });
    expect(r.description).toBe("TWV-CASE-0042 - Virtual Office License Fee - Asha - 11 months 29 days");
  });
});

// The sending paths each had their own copy of this rule; keep them on the one.
describe("senders", () => {
  it.each([
    "src/lib/send-proforma.ts",
    "src/lib/proforma-pdf.ts",
    "src/app/api/billing-statements/[id]/upload-gst-invoice/route.ts",
    "src/app/api/billing-statements/[id]/inbox-send/route.ts",
    "src/app/api/billing-statements/[id]/upload-credit-note/route.ts",
  ])("%s uses voRecipient and reads the profile address", (file) => {
    const src = readFileSync(join(process.cwd(), file), "utf8");
    expect(src).toContain("voRecipient(");
    expect(src).toContain("${BILLING_PROFILE_EMBED}");
  });
});
