import { describe, it, expect } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { pickInvoiceRef, missingInvoiceRef, loadInvoiceFields } from "@/lib/case-invoice-ref";
import { generateLeaveLicensePdf, mergeLeaveLicenseVariables, type LeaveLicenseVariables } from "@/lib/leave-license-generator";
import { carryOverLeaveLicenseVariables } from "@/lib/leave-license-carry-over";

const statement = { statement_number: "TWV-BS-0090", finalized_at: "2026-12-06T20:00:00Z", created_at: "2026-12-01T00:00:00Z" };

describe("pickInvoiceRef", () => {
  it("quotes the statement number for Proforma First, dated in India", () => {
    expect(pickInvoiceRef({ billingMode: "proforma_first", statement, upload: { tally_invoice_number: "GST-1", invoice_date: "2026-12-09" } }))
      .toEqual({ number: "TWV-BS-0090", date: "2026-12-07" });
  });
  it("has no number for GST Direct until the GST invoice is uploaded", () => {
    expect(pickInvoiceRef({ billingMode: "gst_direct", statement, upload: null })).toBeNull();
    expect(pickInvoiceRef({ billingMode: "gst_direct", statement, upload: { tally_invoice_number: "GST-1", invoice_date: "2026-12-09" } }))
      .toEqual({ number: "GST-1", date: "2026-12-09" });
  });
  it("has no number without an invoice", () => {
    expect(pickInvoiceRef({ billingMode: "proforma_first", statement: null, upload: null })).toBeNull();
  });
});

describe("the fee on the agreement", () => {
  const base = mergeLeaveLicenseVariables({
    agreementNumber: "T-1", agreementDate: "2026-12-07", clientName: "Asha", clientEntityType: "llp",
    clientAddress: "1 Test Road, Chennai 600001", locationName: "Centre", locationAddress: "12 Mount Road, Chennai 600002",
    purpose: "business_address", rate: 12000, tenureMonths: 12, startDate: "2027-01-01", securityDeposit: 0,
  } as Parameters<typeof mergeLeaveLicenseVariables>[0]);

  const text = (over: Partial<LeaveLicenseVariables>) => {
    const raw = generateLeaveLicensePdf({ ...base, ...over }).output();
    return [...raw.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map((m) => m[1].replace(/\\(.)/g, "$1")).join(" ").replace(/\s+/g, " ");
  };
  const amount = base.rate_formatted.replace(/[^\d,]/g, "");

  it("shows the amount, with the invoice number only in the heading", () => {
    const t = text({ agreement_fee_display: "amount", invoice_ref_number: "TWV-BS-0090", invoice_ref_date: "2026-12-07" });
    expect(t).toContain(amount);
    expect(t).toContain("Invoice: TWV-BS-0090");
    expect(t).not.toContain("invoice no.");
  });

  it("shows the invoice number and date, and never the amount", () => {
    const t = text({ agreement_fee_display: "invoice", invoice_ref_number: "TWV-BS-0090", invoice_ref_date: "2026-12-07" });
    expect(t).toContain("invoice no. TWV-BS-0090 dated");
    expect(t).not.toContain(amount);
    expect(t).not.toContain("XXXXX");
  });

  it("shows placeholders until there is a number, and calls that not final", () => {
    expect(text({ agreement_fee_display: "invoice" })).toContain("invoice no. XXXXX dated XXXX");
    expect(missingInvoiceRef({ agreement_fee_display: "invoice" })).toBe(true);
    expect(missingInvoiceRef({ agreement_fee_display: "amount" })).toBe(false);
    expect(missingInvoiceRef({ agreement_fee_display: "invoice", invoice_ref_number: "A" })).toBe(false);
  });

  it("does not carry the previous agreement's invoice into a regenerate", () => {
    const next = carryOverLeaveLicenseVariables({ ...base, invoice_ref_number: null }, { invoice_ref_number: "OLD", agreement_fee_display: "invoice" });
    expect(next.invoice_ref_number).toBeNull();
  });
});

// The columns as the database has them. A query naming any other fails there,
// which is how a wrong sort column reached a pull request unnoticed.
const COLUMNS: Record<string, string[]> = {
  cases: ["id", "case_source", "aggregator_id", "billing_profile_id", "payment_timing", "bill_to", "billing_mode", "agreement_fee_display", "agreement_print_format", "metadata", "aggregator"],
  billing_statements: ["id", "case_id", "statement_type", "statement_number", "finalized_at", "created_at", "voided_at"],
  gst_invoice_uploads: ["id", "billing_statement_id", "uploaded_at", "tally_invoice_number", "invoice_date", "superseded_by"],
};

function strictDb(rows: Record<string, Record<string, unknown>[]>) {
  return {
    from: (table: string) => {
      let error: { message: string } | null = null;
      const check = (column: string) => {
        if (!COLUMNS[table].includes(column)) error = { message: `column ${table}.${column} does not exist` };
      };
      const result = () => ({ data: error ? null : rows[table], error });
      const query = {
        select: (list: string) => {
          list.split(",").map((c) => c.trim().split(":")[0]).filter((c) => !c.includes(")")).forEach(check);
          return query;
        },
        eq: (c: string) => { check(c); return query; },
        is: (c: string) => { check(c); return query; },
        order: (c: string) => { check(c); return query; },
        limit: async () => result(),
        maybeSingle: async () => ({ data: error ? null : rows[table][0], error }),
      };
      return query;
    },
  } as unknown as SupabaseClient;
}

describe("loadInvoiceFields", () => {
  it("reads a GST Direct case's uploaded invoice using columns that exist", async () => {
    const db = strictDb({
      cases: [{ case_source: "direct", billing_mode: "gst_direct", agreement_fee_display: "invoice", metadata: null }],
      billing_statements: [{ id: "s1", ...statement }],
      gst_invoice_uploads: [{ tally_invoice_number: "GST-77", invoice_date: "2026-12-09" }],
    });
    expect(await loadInvoiceFields(db, "c1")).toEqual({
      agreement_fee_display: "invoice", invoice_ref_number: "GST-77", invoice_ref_date: "2026-12-09", print_format: null,
    });
  });
});
